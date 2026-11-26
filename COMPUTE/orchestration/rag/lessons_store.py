"""Lessons and their votes in pgvector (003_lessons.sql), on PgVectorStore's pool.

Errors are logged with ids and lengths and re-raised. asyncpg puts argument values
and whole rows into its messages, so only an error's type and SQLSTATE are logged:
prompt and lesson text never reach a log.
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Sequence

import asyncpg

from orchestration.telemetry.metrics import RAG_DB_ERRORS, RAG_QUERY_SECONDS

from .store import PgVectorStore
from .store_types import _vec_literal

logger = logging.getLogger(__name__)

# A lesson with this many more downs than ups is not recalled any more.
HIDE_NET_DOWNS = 2

_UPSERT_SQL = """
    INSERT INTO lessons (run_id, session_id, mode, prompt, lesson, embedding)
    VALUES ($1, $2, $3, $4, $5, $6::vector)
    ON CONFLICT (run_id) DO UPDATE SET
        session_id = EXCLUDED.session_id,
        mode = EXCLUDED.mode,
        prompt = EXCLUDED.prompt,
        lesson = EXCLUDED.lesson,
        embedding = EXCLUDED.embedding
"""

# Exact, on purpose. An HNSW scan yields hnsw.ef_search (40) nearest rows and filters
# after, so 40 hidden lessons near the query would leave nothing for the LIMIT.
# MATERIALIZED keeps the planner off the index: every lesson is filtered and measured,
# then ordered. There is one lesson per upvoted run, and the search has a time limit.
SEARCH_SQL = f"""
    WITH live AS MATERIALIZED (
        SELECT l.run_id, l.lesson, l.embedding <=> $1::vector AS distance
          FROM lessons l
         WHERE (SELECT count(*) FILTER (WHERE v.verdict = 'down')
                     - count(*) FILTER (WHERE v.verdict = 'up')
                  FROM lesson_votes v
                 WHERE v.lesson_run_id = l.run_id) < {HIDE_NET_DOWNS}
    )
    SELECT run_id, lesson, distance
      FROM live
     WHERE distance <= $3::float8
     ORDER BY distance, run_id
     LIMIT $2
"""

_LIST_SQL = """
    SELECT l.run_id, l.session_id, l.mode, l.prompt, l.lesson, l.created_at,
           (SELECT count(*) FROM lesson_votes v
             WHERE v.lesson_run_id = l.run_id AND v.verdict = 'up') AS ups,
           (SELECT count(*) FROM lesson_votes v
             WHERE v.lesson_run_id = l.run_id AND v.verdict = 'down') AS downs
      FROM lessons l
     ORDER BY l.created_at DESC, l.run_id
     LIMIT $1 OFFSET $2
"""

# The lock holds these lessons until the votes are written: a concurrent delete either
# finished first (the row is not returned) or waits for this transaction.
_LOCK_SQL = "SELECT run_id FROM lessons WHERE run_id = ANY($1::text[]) ORDER BY run_id FOR KEY SHARE"

_VOTE_SQL = """
    INSERT INTO lesson_votes (lesson_run_id, voter_run_id, verdict)
    SELECT id, $2, $3 FROM unnest($1::text[]) AS id ORDER BY id
    ON CONFLICT (lesson_run_id, voter_run_id) DO UPDATE SET verdict = EXCLUDED.verdict
"""

_UNVOTE_SQL = "DELETE FROM lesson_votes WHERE voter_run_id = $2 AND lesson_run_id = ANY($1::text[])"


def error_kind(exc: BaseException) -> str:
    """The error's type, with its SQLSTATE when it has one; never its message."""
    state = getattr(exc, "sqlstate", None)
    name = type(exc).__name__
    return f"{name} ({state})" if isinstance(exc, asyncpg.PostgresError) and state else name


@asynccontextmanager
async def _logged(op: str, what: str) -> AsyncIterator[None]:
    try:
        yield
    except Exception as exc:
        logger.error("rag: lessons %s failed (%s): %s", op, what, error_kind(exc))
        RAG_DB_ERRORS.labels(op=f"lessons_{op}").inc()
        raise


class LessonsStore:
    def __init__(self, store: PgVectorStore) -> None:
        self._store = store

    @asynccontextmanager
    async def _conn(self) -> AsyncIterator[Any]:
        pool = await self._store._pool_or_connect()  # noqa: SLF001
        async with pool.acquire() as conn:
            yield conn

    async def upsert(self, *, run_id: str, session_id: str, mode: str, prompt: str,
                     lesson: str, embedding: Sequence[float]) -> None:
        """Add the run's lesson or rewrite it; created_at and its votes are kept."""
        async with _logged("upsert", f"run_id={run_id!r}, prompt {len(prompt)} chars"):
            async with self._conn() as conn:
                await conn.execute(_UPSERT_SQL, run_id, session_id, mode, prompt, lesson,
                                   _vec_literal(embedding))

    async def search(self, query_vec: Sequence[float], *, k: int,
                     max_distance: float) -> list[dict[str, Any]]:
        async with _logged("search", f"k={k}, max_distance={max_distance}"):
            with RAG_QUERY_SECONDS.time():
                rows = await self._store._fetch_in_time(  # noqa: SLF001
                    SEARCH_SQL, [_vec_literal(query_vec), k, max_distance])
        return [{"run_id": r["run_id"], "lesson": r["lesson"], "distance": float(r["distance"])}
                for r in rows]

    async def vote(self, voter_run_id: str, lesson_run_ids: Sequence[str],
                   verdict: str | None) -> set[str]:
        """Set (or, with None, remove) one run's vote on each lesson that exists, in one
        transaction. Returns the lesson ids it applied to; a run's own is never one."""
        ids = [i for i in lesson_run_ids if i != voter_run_id]
        if not ids:
            return set()
        async with _logged("vote", f"voter={voter_run_id!r}, {len(ids)} lesson(s)"):
            async with self._conn() as conn, conn.transaction():
                found = [r["run_id"] for r in await conn.fetch(_LOCK_SQL, ids)]
                if found and verdict is None:
                    await conn.execute(_UNVOTE_SQL, found, voter_run_id)
                elif found:
                    await conn.execute(_VOTE_SQL, found, voter_run_id, verdict)
        return set(found)

    async def page(self, *, limit: int, offset: int) -> tuple[list[dict[str, Any]], int]:
        """One page, newest first, with vote counts; and how many lessons there are."""
        async with _logged("list", f"limit={limit}, offset={offset}"):
            async with self._conn() as conn:
                rows = await conn.fetch(_LIST_SQL, limit, offset)
                total = await conn.fetchval("SELECT count(*) FROM lessons")
        return [{**{key: r[key] for key in ("run_id", "session_id", "mode", "prompt", "lesson")},
                 "ups": int(r["ups"]), "downs": int(r["downs"]),
                 "created_at": r["created_at"].isoformat()} for r in rows], int(total or 0)

    async def delete(self, run_id: str) -> bool:
        """Remove one lesson and the votes on it; False when there was none."""
        async with _logged("delete", f"run_id={run_id!r}"):
            async with self._conn() as conn:
                rows = await conn.fetch("DELETE FROM lessons WHERE run_id = $1 RETURNING run_id",
                                        run_id)
        return bool(rows)
