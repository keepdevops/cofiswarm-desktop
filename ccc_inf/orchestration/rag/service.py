"""HTTP sidecar exposing the existing RAG ingest stack to the React UI.

Endpoints (all return JSON, all allow CORS *):
    GET    /health                    — pgvector reachability + embedder name
    POST   /ingest                    — multipart upload, returns {job_id}
    GET    /jobs/{id}                 — job status / chunk count / error
    GET    /documents[?limit=&offset=&source=] — list source_paths
                                        (paged newest-first; source= substring filter)
    DELETE /documents?source=...      — remove all chunks for one source

Re-uses orchestration/rag/{chunker,embed,store}.py verbatim — no logic fork.
Source-path scheme for uploaded files is `upload://<safe-filename>` so we
never leak filesystem layout and never path-traverse on delete.

CLAUDE.md §2: validation + loud errors. CLAUDE.md §1: keep this file under
300 LOC — job registry already split into service_jobs.py.
"""
from __future__ import annotations

import hashlib
import logging
import os
import re
from typing import Any

from aiohttp import web

from orchestration.rag import chunk_text
from orchestration.rag.embed import HashEmbedder, MLXEmbedder
from orchestration.rag.migrate import apply_migrations
from orchestration.rag.retrieve import retrieve
from orchestration.rag.service_jobs import JobRegistry
from orchestration.rag.store import PgVectorStore, UpsertRow

logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = int(os.environ.get("RAG_INGEST_MAX_BYTES", 25 * 1024 * 1024))
ALLOWED_EXTS = {".md", ".txt", ".py", ".js", ".jsx", ".ts", ".tsx",
                ".cpp", ".cc", ".cxx", ".c", ".h", ".hpp",
                ".yaml", ".yml", ".json"}
SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]")


def _pick_embedder(name: str):
    if name == "mlx":
        return MLXEmbedder()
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


def _safe_name(filename: str) -> str:
    base = os.path.basename(filename or "").strip()
    if not base:
        raise web.HTTPBadRequest(reason="missing filename")
    cleaned = SAFE_NAME_RE.sub("_", base)[:200]
    if not cleaned or cleaned.startswith("."):
        raise web.HTTPBadRequest(reason="invalid filename")
    ext = os.path.splitext(cleaned)[1].lower()
    if ext not in ALLOWED_EXTS:
        raise web.HTTPBadRequest(
            reason=f"extension {ext!r} not in allowlist",
        )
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

    chunks = chunk_text(source_path, text)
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


async def handle_ingest(request: web.Request) -> web.Response:
    reader = await request.multipart()
    field = await reader.next()
    if field is None or field.name != "file":
        raise web.HTTPBadRequest(reason="expected multipart field 'file'")
    safe = _safe_name(field.filename or "")
    source_path = f"upload://{safe}"

    # Stream into memory with a hard cap.
    buf = bytearray()
    while True:
        chunk = await field.read_chunk(size=64 * 1024)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > MAX_UPLOAD_BYTES:
            raise web.HTTPRequestEntityTooLarge(
                max_size=MAX_UPLOAD_BYTES, actual_size=len(buf),
            )
    try:
        text = buf.decode("utf-8", errors="replace")
    except Exception as exc:
        logger.error("rag-ingest: decode %s failed: %s", source_path, exc)
        raise web.HTTPBadRequest(reason="file is not valid text")

    registry: JobRegistry = request.app["jobs"]
    store: PgVectorStore = request.app["store"]
    embedder = request.app["embedder"]
    job = await registry.create(source_path)

    async def work() -> int:
        count, dup_of = await _embed_and_upsert(source_path, text, embedder, store)
        if dup_of is not None:
            job.duplicate_of = dup_of
        return count

    # Fire-and-forget; status flows through the registry.
    request.app.loop.create_task(registry.run(job, work))
    return web.json_response({"job_id": job.id, "source_path": source_path})


async def handle_job(request: web.Request) -> web.Response:
    job_id = request.match_info["job_id"]
    registry: JobRegistry = request.app["jobs"]
    job = await registry.get(job_id)
    if job is None:
        raise web.HTTPNotFound(reason=f"unknown job {job_id}")
    return web.json_response(job.to_dict())


async def handle_embed(request: web.Request) -> web.Response:
    """POST /embed {"texts": [...]} → {"vectors": [[...], ...]}

    Used by the C++ coordinator when embedder == "mlx" so that semantic
    embeddings are computed here in Python and returned as a JSON array.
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
    app = web.Application(middlewares=[cors_mw], client_max_size=MAX_UPLOAD_BYTES)
    app["store"] = PgVectorStore()
    app["embedder"] = _pick_embedder(embedder_name)
    app["embedder_name"] = embedder_name
    app["jobs"] = JobRegistry()
    app.router.add_get("/health", handle_health)
    app.router.add_post("/embed", handle_embed)
    app.router.add_post("/ingest", handle_ingest)
    app.router.add_get("/jobs/{job_id}", handle_job)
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
    logging.basicConfig(
        level=os.environ.get("RAG_INGEST_LOG", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    p = argparse.ArgumentParser(prog="rag-ingest-server")
    p.add_argument("--host", default=os.environ.get("RAG_INGEST_HOST", "127.0.0.1"))
    p.add_argument("--port", type=int,
                   default=int(os.environ.get("RAG_INGEST_PORT", "8001")))
    p.add_argument("--embedder", choices=["hash", "mlx"],
                   default=os.environ.get("RAG_INGEST_EMBEDDER", "hash"))
    args = p.parse_args()
    web.run_app(make_app(args.embedder), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
