"""Read-only pgvector access for `brewctl rag export` (agent:// sessions only).

Owns a small asyncpg pool on the same DSN as PgVectorStore and issues SELECTs
only: the export never writes to the store. These queries live here, not as
PgVectorStore methods, because store.py is already over the 300-line budget.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Protocol

import asyncpg

from .store import DEFAULT_DSN, masked_dsn

logger = logging.getLogger(__name__)

AGENT_PREFIX = "agent://"


def like_escape(text: str) -> str:
    """Escape LIKE metacharacters so `text` matches literally (ESCAPE '\\')."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@dataclass(frozen=True)
class SourceRow:
    source_path: str
    latest: datetime


@dataclass(frozen=True)
class ChunkRow:
    source_path: str
    chunk_idx: int
    content: str
    line_start: int | None
    line_end: int | None
    created_at: datetime
    # sha256 of the whole answer this chunk came from (stamped at ingest).
    content_hash: str | None = None


class SessionReader(Protocol):
    async def list_sources(self, session_prefix: str) -> list[SourceRow]: ...
    async def fetch_chunks(self, session_id: str) -> list[ChunkRow]: ...
    async def close(self) -> None: ...


def _metadata(raw: Any) -> dict[str, Any]:
    # asyncpg returns JSONB as text unless a codec is registered (as store.py assumes).
    return json.loads(raw) if isinstance(raw, str) else dict(raw or {})


def _line(meta: dict[str, Any], key: str) -> int | None:
    value = meta.get(key)
    return value if isinstance(value, int) else None


def _hash(meta: dict[str, Any]) -> str | None:
    value = meta.get("content_hash")
    return value if isinstance(value, str) else None


class PgSessionReader:
    """SessionReader over pgvector. SELECT-only."""

    def __init__(self, dsn: str = DEFAULT_DSN) -> None:
        self.dsn = dsn
        self._pool: asyncpg.Pool | None = None

    async def _pool_or_connect(self) -> asyncpg.Pool:
        if self._pool is None:
            try:
                self._pool = await asyncpg.create_pool(self.dsn, min_size=1, max_size=2)
            except Exception as exc:
                logger.error("rag export: cannot connect to %s: %s", masked_dsn(self.dsn), exc)
                raise
        return self._pool

    async def _fetch(self, sql: str, *args: Any) -> list[Any]:
        pool = await self._pool_or_connect()
        try:
            async with pool.acquire() as conn:
                return await conn.fetch(sql, *args)
        except Exception as exc:
            logger.error("rag export: query failed (args=%s): %s", args, exc)
            raise

    async def list_sources(self, session_prefix: str) -> list[SourceRow]:
        """agent:// sources whose session ID starts with `session_prefix`
        ("" = every session), newest first."""
        rows = await self._fetch(
            """SELECT source_path, MAX(created_at) AS latest
                 FROM chunks
                WHERE source_path LIKE $1 ESCAPE '\\'
                GROUP BY source_path
                ORDER BY latest DESC, source_path""",
            AGENT_PREFIX + like_escape(session_prefix) + "%",
        )
        return [SourceRow(r["source_path"], r["latest"]) for r in rows]

    async def fetch_chunks(self, session_id: str) -> list[ChunkRow]:
        """Every chunk of every agent in exactly this session, in order."""
        rows = await self._fetch(
            """SELECT source_path, chunk_idx, content, metadata, created_at
                 FROM chunks
                WHERE source_path LIKE $1 ESCAPE '\\'
                ORDER BY source_path, chunk_idx""",
            AGENT_PREFIX + like_escape(session_id) + "/%",
        )
        out: list[ChunkRow] = []
        for r in rows:
            meta = _metadata(r["metadata"])
            out.append(ChunkRow(r["source_path"], int(r["chunk_idx"]), r["content"],
                                _line(meta, "line_start"), _line(meta, "line_end"),
                                r["created_at"], _hash(meta)))
        return out

    async def close(self) -> None:
        if self._pool is not None:
            await self._pool.close()
            self._pool = None
