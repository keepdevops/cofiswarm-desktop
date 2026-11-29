"""HTTP sidecar exposing the existing RAG ingest stack to the React UI.

Endpoints (all return JSON; a request from another origin is refused with a logged 403
by the origin gate, orchestration/http_cors.py):
    GET    /health                    — pgvector reachability + embedder name
    GET    /mlx                       — this process's MLX memory (embedder only)
    POST   /ingest-agent              — embed one agent's session response
    GET    /documents[?limit=&offset=&source=] — list source_paths
                                        (paged newest-first; source= substring filter)
    DELETE /documents?source=...      — remove all chunks for one source
    /lessons, /lessons/…              — lessons and their votes (lessons_service.py)

The store is fed *only* by in-session agent responses (no file uploads). Each
response is keyed `agent://<session_id>/<agent_id>` so the existing content-hash
dedup, source listing and delete-by-source all keep working unchanged.

Re-uses orchestration/rag/{chunker,embed,store}.py verbatim — no logic fork.

CLAUDE.md §2: validation + loud errors. CLAUDE.md §1: keep this file under 300 LOC.
"""
from __future__ import annotations

import logging
import os
import sys

from aiohttp import web

from ..http_cors import cors_middleware
from ..stack_ports import stack_port

from orchestration.rag.migrate import apply_migrations
from orchestration.rag.retrieve import retrieve
from orchestration.rag.store import PgVectorStore, masked_dsn

from .lessons_service import register_lessons
from .mlx_memory import handle_mlx
from .service_helpers import (  # noqa: F401  (re-exported: callers import these from service)
    MAX_BODY_BYTES, SAFE_SEG_RE, _embed_and_upsert, _parse_int, _pick_embedder, _safe_segment,
)

logger = logging.getLogger(__name__)


class RagDatabaseUnavailable(RuntimeError):
    """pgvector could not be reached at startup: an expected condition, not a crash."""

# Largest GET /documents page. No client pages today; an absent limit lists all.
MAX_PAGE = 10_000


async def handle_health(request: web.Request) -> web.Response:
    store: PgVectorStore = request.app["store"]
    embedder_name: str = request.app["embedder_name"]
    try:
        pool = await store._pool_or_connect()  # noqa: SLF001
        async with pool.acquire() as conn:
            await conn.fetchval("SELECT 1")
        return web.json_response({"ok": True, "embedder": embedder_name})
    except Exception as exc:
        logger.error("rag-ingest: health probe failed: %s", exc)
        return web.json_response(
            {"ok": False, "embedder": embedder_name, "error": str(exc)},
            status=503,
        )


async def handle_ingest_agent(request: web.Request) -> web.Response:
    """POST /ingest-agent — embed one agent's in-session response.

    Body: {"session_id": str, "agent_id": str, "response": str}. The text is
    chunked + embedded synchronously (the caller fires this off the request
    path) and keyed `agent://<session_id>/<agent_id>`. Re-running the same
    agent in the same session overwrites that source in place; an identical
    response already stored under another key is deduped via content hash.
    """
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError(f"expected JSON object, got {type(body).__name__}")
    except Exception as exc:
        logger.error("ingest-agent: invalid JSON: %s", exc)
        raise web.HTTPBadRequest(reason="invalid JSON body")

    session_id = _safe_segment(body.get("session_id", ""), field="session_id")
    agent_id = _safe_segment(body.get("agent_id", ""), field="agent_id")
    response = body.get("response")
    if not isinstance(response, str) or not response.strip():
        raise web.HTTPBadRequest(reason="'response' must be a non-empty string")
    if len(response.encode("utf-8")) > MAX_BODY_BYTES:
        raise web.HTTPRequestEntityTooLarge(
            max_size=MAX_BODY_BYTES, actual_size=len(response.encode("utf-8")),
        )

    source_path = f"agent://{session_id}/{agent_id}"
    store: PgVectorStore = request.app["store"]
    embedder = request.app["embedder"]
    try:
        count, dup_of = await _embed_and_upsert(source_path, response, embedder, store)
    except Exception as exc:
        logger.error("ingest-agent: embed/upsert %s failed: %s", source_path, exc)
        raise web.HTTPInternalServerError(reason=f"ingest error: {exc}")
    return web.json_response(
        {"source_path": source_path, "chunks": count, "duplicate_of": dup_of}
    )


async def handle_embed(request: web.Request) -> web.Response:
    """POST /embed {"texts": [...]} → {"vectors": [[...], ...]}

    Used by the C++ coordinator for any embedder it cannot compute itself
    (mlx, llama) so that query-time vectors come from the SAME embedder that
    produced the stored ones. A mismatch here is silent: distances still
    compute, they are just meaningless.
    """
    try:
        body = await request.json()
    except Exception as exc:
        logger.error("rag-embed: invalid JSON: %s", exc)
        raise web.HTTPBadRequest(reason="invalid JSON body")
    if not isinstance(body, dict):
        logger.error("rag-embed: body is %s, not an object", type(body).__name__)
        raise web.HTTPBadRequest(reason="request body must be a JSON object")
    texts = body.get("texts")
    if not isinstance(texts, list) or not all(isinstance(t, str) for t in texts):
        raise web.HTTPBadRequest(reason="'texts' must be a list of strings")
    if len(texts) > 512:
        raise web.HTTPBadRequest(reason="'texts' exceeds max batch size of 512")
    embedder = request.app["embedder"]
    try:
        vectors = await embedder.embed(texts)
    except Exception as exc:
        logger.error("rag-embed: embed failed: %s", exc)
        raise web.HTTPInternalServerError(reason=f"embed error: {exc}")
    return web.json_response({"vectors": vectors})


async def handle_retrieve(request: web.Request) -> web.Response:
    """POST /retrieve — embed query and return top-k chunks for orchestration modes."""
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError(f"expected JSON object, got {type(body).__name__}")
    except Exception as exc:
        logger.error("retrieve: bad JSON: %s", exc)
        raise web.HTTPBadRequest(reason="invalid JSON")
    raw_query, k, raw_sources = body.get("query"), body.get("k", 3), body.get("sources")
    problem = None
    if not isinstance(raw_query, str) or not raw_query.strip():
        problem = "'query' must be a non-empty string"
    elif isinstance(k, bool) or not isinstance(k, int) or k < 1:
        problem = "'k' must be a positive integer"
    elif raw_sources is not None and not isinstance(raw_sources, list):
        problem = "'sources' must be a list of source paths"
    if problem:
        logger.error("retrieve: refused: %s", problem)
        raise web.HTTPBadRequest(reason=problem)
    query = raw_query.strip()
    sources = [s for s in raw_sources if isinstance(s, str) and s.strip()] \
        if raw_sources else None
    try:
        hits = await retrieve(query, embedder=request.app["embedder"],
                              store=request.app["store"], k=k, sources=sources or None)
    except Exception as exc:
        logger.error("retrieve: failed query=%r: %s", query[:60], exc)
        raise web.HTTPInternalServerError(reason=str(exc))
    return web.json_response({
        "chunks": [
            {"content": h.content, "source_path": h.source_path, "distance": h.distance}
            for h in hits
        ]
    })


async def handle_documents(request: web.Request) -> web.Response:
    store: PgVectorStore = request.app["store"]
    if request.method == "DELETE":
        src = request.query.get("source", "").strip()
        if not src:
            raise web.HTTPBadRequest(reason="missing ?source=")
        removed = await store.delete_source(src)
        return web.json_response({"source_path": src, "removed": removed})
    limit = _parse_int(request.query.get("limit"), default=None, minimum=1, maximum=MAX_PAGE)
    offset = _parse_int(request.query.get("offset"), default=0, minimum=0) or 0
    source = (request.query.get("source") or "").strip() or None
    docs = await store.list_sources(limit=limit, offset=offset, source=source)
    total = await store.count_sources(source=source)
    return web.json_response({"documents": docs, "total": total,
                              "limit": limit, "offset": offset, "source": source})


async def handle_documents_batch_delete(request: web.Request) -> web.Response:
    """Atomically delete chunks for many sources in one request.
    Body: {"sources": ["src1", "src2", ...]}. Returns {sources, removed}."""
    store: PgVectorStore = request.app["store"]
    try:
        body = await request.json()
    except Exception as exc:
        logger.error("batch-delete: invalid JSON body: %s", exc)
        raise web.HTTPBadRequest(reason="invalid JSON body")
    raw = body.get("sources") if isinstance(body, dict) else None
    if not isinstance(raw, list):
        raise web.HTTPBadRequest(reason="missing or invalid 'sources' list")
    # Refuse the whole request on one bad entry: dropping it and deleting the
    # rest hid the caller's mistake behind a 200.
    if not raw or not all(isinstance(s, str) and s.strip() for s in raw):
        logger.error("batch-delete: refused sources %r", raw[:10])
        raise web.HTTPBadRequest(reason="'sources' must be a non-empty list of non-blank strings")
    sources = raw
    removed = await store.delete_sources(sources)
    return web.json_response({"sources": sources, "removed": removed})


def make_app(embedder_name: str = "hash") -> web.Application:
    app = web.Application(middlewares=[cors_middleware("GET, POST, PUT, DELETE, OPTIONS", service="RAG")], client_max_size=MAX_BODY_BYTES)
    app["store"] = PgVectorStore()
    app["embedder"] = _pick_embedder(embedder_name)
    app["embedder_name"] = embedder_name
    app.router.add_get("/health", handle_health)
    app.router.add_get("/mlx", handle_mlx)
    app.router.add_post("/embed", handle_embed)
    app.router.add_post("/ingest-agent", handle_ingest_agent)
    app.router.add_get("/documents", handle_documents)
    app.router.add_delete("/documents", handle_documents)
    app.router.add_post("/documents/batch-delete", handle_documents_batch_delete)
    app.router.add_post("/retrieve", handle_retrieve)
    register_lessons(app)

    async def _migrate(app_: web.Application) -> None:
        # Connect first: a database that is not running is an expected state
        # (pgvector is optional), reported in one line by main(). Migration
        # errors after a successful connect stay loud.
        store = app_["store"]
        try:
            await store._pool_or_connect()  # noqa: SLF001 — logs the driver's reason
        except Exception as exc:
            raise RagDatabaseUnavailable(masked_dsn(store.dsn)) from exc
        # Bring the schema up to date on every boot (idempotent), so existing
        # pgvector volumes pick up new migrations the initdb mount never reruns.
        await apply_migrations(store)
    app.on_startup.append(_migrate)

    async def _cleanup(app_: web.Application) -> None:
        await app_["store"].close()
    app.on_cleanup.append(_cleanup)
    return app


def main() -> None:
    import argparse
    logging.basicConfig(
        level=os.environ.get("RAG_INGEST_LOG", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    p = argparse.ArgumentParser(prog="rag-ingest-server")
    p.add_argument("--host", default=os.environ.get("RAG_INGEST_HOST", "127.0.0.1"))
    p.add_argument("--port", type=int, default=stack_port("RAG_INGEST_PORT"))
    # The platform's embedder, as brewctl and the coordinator default (mlx on
    # macOS, llama elsewhere); hash only when asked for. It must match what the
    # coordinator embeds queries with, or retrieval returns unrelated chunks.
    p.add_argument("--embedder", choices=["hash", "mlx", "llama"],
                   default=os.environ.get("RAG_INGEST_EMBEDDER")
                   or ("mlx" if sys.platform == "darwin" else "llama"))
    args = p.parse_args()
    try:
        web.run_app(make_app(args.embedder), host=args.host, port=args.port)
    except RagDatabaseUnavailable as exc:
        logger.error(
            "rag-ingest: pgvector is not reachable at %s — RAG is off; everything else "
            "works without it. Start pgvector (from a checkout, with Docker running: "
            "`bash ccc_scripts/rag-docker-compose.sh up`) or set RAG_DSN to your database.", exc)
        sys.exit(1)


if __name__ == "__main__":
    main()
