"""HTTP sidecar exposing the existing RAG ingest stack to the React UI.

Endpoints (all return JSON, all allow CORS *):
    GET    /health                    — pgvector reachability + embedder name
    POST   /ingest-agent              — embed one agent's session response
    GET    /documents[?limit=&offset=&source=] — list source_paths
                                        (paged newest-first; source= substring filter)
    DELETE /documents?source=...      — remove all chunks for one source

The store is fed *only* by in-session agent responses (no file uploads). Each
response is keyed `agent://<session_id>/<agent_id>` so the existing content-hash
dedup, source listing and delete-by-source all keep working unchanged.

Re-uses orchestration/rag/{chunker,embed,store}.py verbatim — no logic fork.

CLAUDE.md §2: validation + loud errors. CLAUDE.md §1: keep this file under 300 LOC.
"""
from __future__ import annotations

import hashlib
import logging
import os
import re
from typing import Any

from aiohttp import web

from orchestration.rag import chunk_text
from orchestration.rag.embed import HashEmbedder, LlamaEmbedder, MLXEmbedder
from orchestration.rag.migrate import apply_migrations
from orchestration.rag.retrieve import retrieve
from orchestration.rag.store import PgVectorStore, UpsertRow

logger = logging.getLogger(__name__)

# Hard cap on a single ingest body. Agent responses are text, so this is a
# loud guard against a runaway generation rather than a typical limit.
MAX_BODY_BYTES = int(os.environ.get("RAG_INGEST_MAX_BYTES", 4 * 1024 * 1024))
SAFE_SEG_RE = re.compile(r"[^A-Za-z0-9._-]")


def _pick_embedder(name: str):
    if name == "mlx":
        return MLXEmbedder()
    if name == "llama":
        return LlamaEmbedder()
    if name == "hash":
        return HashEmbedder()
    raise web.HTTPBadRequest(reason=f"unknown embedder: {name}")


def _parse_int(raw: str | None, *, default: int | None, minimum: int) -> int | None:
    """Parse a query-string int, rejecting malformed/out-of-range values loudly."""
    if raw is None or raw == "":
        return default
    try:
        val = int(raw)
    except (TypeError, ValueError):
        raise web.HTTPBadRequest(reason=f"expected integer, got {raw!r}")
    if val < minimum:
        raise web.HTTPBadRequest(reason=f"value {val} below minimum {minimum}")
    return val


def _safe_segment(raw: str, *, field: str) -> str:
    """Sanitize a source_path segment (session/agent id) so the `agent://`
    scheme can never be broken or path-traversed. Rejects empty loudly."""
    cleaned = SAFE_SEG_RE.sub("_", (raw or "").strip())[:120]
    if not cleaned:
        raise web.HTTPBadRequest(reason=f"'{field}' is empty after sanitizing")
    return cleaned


def _cors(resp: web.StreamResponse) -> web.StreamResponse:
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    return resp


@web.middleware
async def cors_mw(request: web.Request, handler: Any) -> web.StreamResponse:
    if request.method == "OPTIONS":
        return _cors(web.Response(status=204))
    try:
        resp = await handler(request)
    except web.HTTPException as exc:
        _cors(exc)
        raise
    return _cors(resp)


async def _embed_and_upsert(
    source_path: str, text: str, embedder, store: PgVectorStore,
) -> tuple[int, str | None]:
    """Embed + upsert the document's chunks.

    Returns ``(chunks_written, duplicate_of)``. Content dedup: if byte-identical
    content already exists under a *different* source_path, skip embedding and
    upsert entirely and return ``(0, that_path)``. Re-uploading the same
    source_path is excluded from the check, so path-keyed idempotent updates
    still re-embed in place. The sha256 is stamped into each chunk's metadata
    so future uploads can detect this document as their duplicate.
    """
    content_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()
    dup_of = await store.find_source_by_hash(content_hash, exclude_path=source_path)
    if dup_of is not None:
        logger.info("rag-ingest: %s is a content duplicate of %s — skipping embed",
                    source_path, dup_of)
        return 0, dup_of

    # Split against the embedder's real tokenizer when it has one. Without this
    # the cap is a character estimate, and no single ratio fits both prose and
    # the ASCII diagrams agents produce — an over-long chunk is rejected by the
    # server, which fails the whole ingest.
    chunks = chunk_text(source_path, text,
                        count_tokens=getattr(embedder, "count_tokens", None))
    if not chunks:
        logger.error("rag-ingest: %s produced 0 chunks", source_path)
        return 0, None
    vecs = await embedder.embed([c.content for c in chunks])
    rows = [
        UpsertRow(
            source_path=c.source_path,
            chunk_idx=c.chunk_idx,
            content=c.content,
            embedding=v,
            metadata={**c.metadata, "content_hash": content_hash},
        )
        for c, v in zip(chunks, vecs)
    ]
    return await store.upsert_chunks(rows), None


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
    query = (body.get("query") or "").strip()
    if not query:
        raise web.HTTPBadRequest(reason="'query' required")
    k = max(1, int(body.get("k", 3)))
    raw_sources = body.get("sources")
    sources = [s for s in raw_sources if isinstance(s, str) and s.strip()] \
        if isinstance(raw_sources, list) else None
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
    limit = _parse_int(request.query.get("limit"), default=None, minimum=1)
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
    sources = [s for s in raw if isinstance(s, str) and s.strip()]
    if not sources:
        raise web.HTTPBadRequest(reason="'sources' must be a non-empty list of strings")
    removed = await store.delete_sources(sources)
    return web.json_response({"sources": sources, "removed": removed})


def make_app(embedder_name: str = "hash") -> web.Application:
    app = web.Application(middlewares=[cors_mw], client_max_size=MAX_BODY_BYTES)
    app["store"] = PgVectorStore()
    app["embedder"] = _pick_embedder(embedder_name)
    app["embedder_name"] = embedder_name
    app.router.add_get("/health", handle_health)
    app.router.add_post("/embed", handle_embed)
    app.router.add_post("/ingest-agent", handle_ingest_agent)
    app.router.add_get("/documents", handle_documents)
    app.router.add_delete("/documents", handle_documents)
    app.router.add_post("/documents/batch-delete", handle_documents_batch_delete)
    app.router.add_post("/retrieve", handle_retrieve)

    async def _migrate(app_: web.Application) -> None:
        # Bring the schema up to date on every boot (idempotent), so existing
        # pgvector volumes pick up new migrations the initdb mount never reruns.
        await apply_migrations(app_["store"])
    app.on_startup.append(_migrate)

    async def _cleanup(app_: web.Application) -> None:
        await app_["store"].close()
    app.on_cleanup.append(_cleanup)
    return app


def main() -> None:
    import argparse
    import sys
    logging.basicConfig(
        level=os.environ.get("RAG_INGEST_LOG", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    p = argparse.ArgumentParser(prog="rag-ingest-server")
    p.add_argument("--host", default=os.environ.get("RAG_INGEST_HOST", "127.0.0.1"))
    p.add_argument("--port", type=int,
                   default=int(os.environ.get("RAG_INGEST_PORT", "8001")))
    embedder_choices = (["hash", "mlx", "llama"] if sys.platform == "darwin"
                        else ["hash", "llama"])
    embedder_default = os.environ.get("RAG_INGEST_EMBEDDER", "hash")
    if embedder_default not in embedder_choices:
        embedder_default = "llama" if "llama" in embedder_choices else "hash"
    p.add_argument("--embedder", choices=embedder_choices, default=embedder_default)
    args = p.parse_args()
    web.run_app(make_app(args.embedder), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
