"""pgvector store via asyncpg. All DB errors are logged loudly (CLAUDE.md §2)."""
from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass
from typing import Any, Protocol, Sequence

import asyncpg

from orchestration.telemetry.metrics import RAG_DB_ERRORS, RAG_QUERY_SECONDS

logger = logging.getLogger(__name__)

DEFAULT_DSN = os.environ.get(
    "RAG_DSN", "postgresql://matrix:matrix@127.0.0.1:5433/matrix_rag"
)


# Session/chat history is keyed agent://<session>/<agent>. The store is
# history-only by default: anything else (filesystem-indexed source files) is
# refused at ingest so application code can never re-enter the vector store.
# Set RAG_ALLOW_FILE_INGEST=1 to deliberately index a directory.
HISTORY_PREFIXES = ("agent://",)


def file_ingest_allowed() -> bool:
    """True when non-history (filesystem) ingestion is explicitly enabled."""
    return os.environ.get("RAG_ALLOW_FILE_INGEST", "").strip().lower() in {
        "1", "true", "yes", "on",
    }


def is_history_path(source_path: object) -> bool:
    """True when source_path is a session/chat history key (agent://…)."""
    return isinstance(source_path, str) and source_path.startswith(HISTORY_PREFIXES)


@dataclass(frozen=True)
class UpsertRow:
    source_path: str
    chunk_idx: int
    content: str
    embedding: Sequence[float]
    metadata: dict[str, Any]


@dataclass(frozen=True)
class SearchHit:
    id: int
    source_path: str
    chunk_idx: int
    content: str
    metadata: dict[str, Any]
    distance: float


class StoreProtocol(Protocol):
    async def upsert_chunks(self, rows: Sequence[UpsertRow]) -> int: ...
    async def search(self, query_vec: Sequence[float], k: int = 3,
                     sources: Sequence[str] | None = None) -> list[SearchHit]: ...


def _vec_literal(v: Sequence[float]) -> str:
    """Render a Python list as a pgvector literal: '[0.1,0.2,...]'."""
    return "[" + ",".join(f"{x:.6f}" for x in v) + "]"


def _ilike_pattern(substr: str) -> str:
    """Build a case-insensitive substring ILIKE pattern, escaping the LIKE
    metacharacters (\\ % _) so user input matches literally (use ESCAPE '\\')."""
    esc = substr.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{esc}%"


class PgVectorStore:
    def __init__(self, dsn: str = DEFAULT_DSN) -> None:
        self.dsn = dsn
        self._pool: asyncpg.Pool | None = None

    async def _pool_or_connect(self) -> asyncpg.Pool:
        if self._pool is None:
            try:
                self._pool = await asyncpg.create_pool(self.dsn, min_size=1, max_size=4)
            except Exception as exc:
                logger.error("rag: failed to connect to %s: %s", self.dsn, exc)
                RAG_DB_ERRORS.labels(op="connect").inc()
                raise
        return self._pool

    async def close(self) -> None:
        if self._pool is not None:
            await self._pool.close()
            self._pool = None

    async def upsert_chunks(self, rows: Sequence[UpsertRow]) -> int:
        if not rows:
            return 0
        rows = self._guard_history_only(rows)
        if not rows:
            return 0
        pool = await self._pool_or_connect()
        payload = [
            (r.source_path, r.chunk_idx, r.content, _vec_literal(r.embedding),
             json.dumps(r.metadata))
            for r in rows
        ]
        sql = """
            INSERT INTO chunks (source_path, chunk_idx, content, embedding, metadata)
            VALUES ($1, $2, $3, $4::vector, $5::jsonb)
            ON CONFLICT (source_path, chunk_idx) DO UPDATE SET
                content = EXCLUDED.content,
                embedding = EXCLUDED.embedding,
                metadata = EXCLUDED.metadata,
                created_at = now()
        """
        try:
            async with pool.acquire() as conn:
                await conn.executemany(sql, payload)
            return len(rows)
        except Exception as exc:
            logger.error("rag: upsert of %d rows failed: %s", len(rows), exc)
            RAG_DB_ERRORS.labels(op="upsert").inc()
            raise

    @staticmethod
    def _guard_history_only(rows: Sequence[UpsertRow]) -> list[UpsertRow]:
        """Drop any non-history rows unless file ingest is explicitly enabled.

        This is the unbypassable chokepoint for both /ingest-agent and
        ``brewctl rag index``: keeps the store history-only by default and
        logs loudly (CLAUDE.md §2) when source files are refused."""
        rows = list(rows)
        if file_ingest_allowed():
            return rows
        kept = [r for r in rows if is_history_path(r.source_path)]
        blocked = len(rows) - len(kept)
        if blocked:
            paths = sorted({r.source_path for r in rows
                            if not is_history_path(r.source_path)})
            shown = ", ".join(paths[:5]) + (" …" if len(paths) > 5 else "")
            logger.error(
                "rag: refused %d non-history chunk(s) from %d source(s) "
                "(history-only; set RAG_ALLOW_FILE_INGEST=1 to override): %s",
                blocked, len(paths), shown)
            RAG_DB_ERRORS.labels(op="ingest_guard").inc()
        return kept

    async def find_source_by_hash(
        self, content_hash: str, exclude_path: str | None = None,
    ) -> str | None:
        """Return an existing source_path whose chunks carry ``content_hash``
        in their metadata, or None. ``exclude_path`` skips the caller's own
        path so re-uploading the same file (idempotent path-keyed update) is
        not mistaken for a cross-path duplicate. Backs content dedup at ingest.
        """
        if not content_hash:
            return None
        pool = await self._pool_or_connect()
        sql = "SELECT source_path FROM chunks WHERE metadata ->> 'content_hash' = $1"
        args: list[Any] = [content_hash]
        if exclude_path is not None:
            args.append(exclude_path)
            sql += f" AND source_path <> ${len(args)}"
        sql += " LIMIT 1"
        try:
            async with pool.acquire() as conn:
                return await conn.fetchval(sql, *args)
        except Exception as exc:
            logger.error("rag: find_source_by_hash(%s) failed: %s",
                         content_hash[:12], exc)
            RAG_DB_ERRORS.labels(op="hash_lookup").inc()
            raise

    async def count_sources(self, source: str | None = None) -> int:
        """Number of distinct source_paths, optionally filtered by substring."""
        pool = await self._pool_or_connect()
        sql = "SELECT COUNT(DISTINCT source_path) FROM chunks"
        args: list[Any] = []
        if source:
            args.append(_ilike_pattern(source))
            sql += " WHERE source_path ILIKE $1 ESCAPE '\\'"
        try:
            async with pool.acquire() as conn:
                return int(await conn.fetchval(sql, *args) or 0)
        except Exception as exc:
            logger.error("rag: count_sources(source=%r) failed: %s", source, exc)
            RAG_DB_ERRORS.labels(op="count").inc()
            raise

    async def list_sources(
        self, limit: int | None = None, offset: int = 0,
        source: str | None = None,
    ) -> list[dict[str, Any]]:
        """Return one row per source_path: {source_path, chunks, latest}.

        ``limit``/``offset`` page the result (newest first). ``limit=None``
        returns every source — callers facing large stores should page.
        ``source`` filters to source_paths containing that substring (case-
        insensitive), so the UI can search the whole store, not just a page."""
        pool = await self._pool_or_connect()
        args: list[Any] = []
        where = ""
        if source:
            args.append(_ilike_pattern(source))
            where = f" WHERE source_path ILIKE ${len(args)} ESCAPE '\\'"
        sql = f"""
            SELECT source_path,
                   COUNT(*)        AS chunks,
                   MAX(created_at) AS latest
              FROM chunks
             {where}
             GROUP BY source_path
             ORDER BY latest DESC, source_path ASC
        """
        if limit is not None:
            args.append(int(limit))
            sql += f" LIMIT ${len(args)}"
        if offset:
            args.append(int(offset))
            sql += f" OFFSET ${len(args)}"
        try:
            async with pool.acquire() as conn:
                rows = await conn.fetch(sql, *args)
        except Exception as exc:
            logger.error("rag: list_sources(limit=%s, offset=%s, source=%r) "
                         "failed: %s", limit, offset, source, exc)
            RAG_DB_ERRORS.labels(op="list").inc()
            raise
        return [
            {
                "source_path": r["source_path"],
                "chunks": int(r["chunks"]),
                "latest": r["latest"].isoformat() if r["latest"] else None,
            }
            for r in rows
        ]

    async def delete_source(self, source_path: str) -> int:
        """Delete all chunks for one source_path. Returns rows removed."""
        pool = await self._pool_or_connect()
        try:
            async with pool.acquire() as conn:
                tag = await conn.execute(
                    "DELETE FROM chunks WHERE source_path = $1", source_path,
                )
        except Exception as exc:
            logger.error("rag: delete_source(%s) failed: %s", source_path, exc)
            RAG_DB_ERRORS.labels(op="delete").inc()
            raise
        try:
            return int(tag.rsplit(" ", 1)[-1])
        except (ValueError, AttributeError):
            return 0

    async def delete_sources(self, source_paths: Sequence[str]) -> int:
        """Atomically delete all chunks for many source_paths in one
        statement. Returns total rows removed. No-op (0) on empty input."""
        paths = [p for p in source_paths if isinstance(p, str) and p.strip()]
        if not paths:
            return 0
        pool = await self._pool_or_connect()
        try:
            async with pool.acquire() as conn:
                tag = await conn.execute(
                    "DELETE FROM chunks WHERE source_path = ANY($1::text[])", paths,
                )
        except Exception as exc:
            logger.error("rag: delete_sources(%d paths) failed: %s", len(paths), exc)
            RAG_DB_ERRORS.labels(op="delete").inc()
            raise
        try:
            return int(tag.rsplit(" ", 1)[-1])
        except (ValueError, AttributeError):
            return 0

    async def search(
        self,
        query_vec: Sequence[float],
        k: int = 3,
        sources: Sequence[str] | None = None,
    ) -> list[SearchHit]:
        """Nearest-k chunks. When ``sources`` is given, restrict to those
        source_paths so retrieval is scoped to specific indexed documents."""
        pool = await self._pool_or_connect()
        src_filter = "WHERE source_path = ANY($3::text[])" if sources else ""
        sql = f"""
            SELECT id, source_path, chunk_idx, content, metadata,
                   embedding <=> $1::vector AS distance
              FROM chunks
             {src_filter}
             ORDER BY embedding <=> $1::vector
             LIMIT $2
        """
        args = [_vec_literal(query_vec), k]
        if sources:
            args.append(list(sources))
        with RAG_QUERY_SECONDS.time():
            try:
                async with pool.acquire() as conn:
                    rows = await conn.fetch(sql, *args)
            except Exception as exc:
                logger.error("rag: search failed (k=%d, sources=%s): %s",
                             k, list(sources) if sources else None, exc)
                RAG_DB_ERRORS.labels(op="search").inc()
                raise
        return [
            SearchHit(
                id=r["id"],
                source_path=r["source_path"],
                chunk_idx=r["chunk_idx"],
                content=r["content"],
                metadata=json.loads(r["metadata"]) if isinstance(r["metadata"], str)
                         else dict(r["metadata"] or {}),
                distance=float(r["distance"]),
            )
            for r in rows
        ]
