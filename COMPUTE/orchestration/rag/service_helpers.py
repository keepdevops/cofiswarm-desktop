"""Request validation and the embed+upsert step for the RAG ingest sidecar.

Split out of service.py to keep it under the size limit. service.py
re-exports every name here, and these log under the same logger name, so
callers and log output are unchanged.
"""
from __future__ import annotations

import hashlib
import logging
import os
import re

from aiohttp import web

from orchestration.rag import chunk_text
from orchestration.rag.embed import HashEmbedder, LlamaEmbedder, MLXEmbedder
from orchestration.rag.store import PgVectorStore, UpsertRow

logger = logging.getLogger("orchestration.rag.service")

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


def _parse_int(raw: str | None, *, default: int | None, minimum: int,
               maximum: int = 2**31 - 1) -> int | None:
    """Parse a query-string int, rejecting malformed/out-of-range values loudly.

    The maximum keeps values inside the database's int64: 10**20 used to reach
    asyncpg and come back as a 500."""
    if raw is None or raw == "":
        return default
    try:
        val = int(raw)
    except (TypeError, ValueError):
        raise web.HTTPBadRequest(reason=f"expected integer, got {raw!r}")
    if val < minimum:
        raise web.HTTPBadRequest(reason=f"value {val} below minimum {minimum}")
    if val > maximum:
        raise web.HTTPBadRequest(reason=f"value {val} above maximum {maximum}")
    return val


def _safe_segment(raw: object, *, field: str) -> str:
    """Sanitize a source_path segment (session/agent id) so the `agent://`
    scheme can never be broken or path-traversed. Rejects empty loudly."""
    if not isinstance(raw, str):
        raise web.HTTPBadRequest(reason=f"'{field}' must be a string")
    cleaned = SAFE_SEG_RE.sub("_", (raw or "").strip())[:120]
    if not cleaned:
        raise web.HTTPBadRequest(reason=f"'{field}' is empty after sanitizing")
    return cleaned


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
