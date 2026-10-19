"""Idempotent migration runner for the pgvector store.

Applies every ``NNN_*.sql`` file in ``migrations/`` in filename order on each
startup. The docker-entrypoint-initdb.d mount only runs on a *fresh* data
volume, so existing deployments would never pick up new migrations (e.g. the
content-hash index in 002) without this. Every migration uses
``CREATE ... IF NOT EXISTS``, so re-running the whole set every boot is safe.

CLAUDE.md §2: failures log loudly and re-raise — a half-migrated store must not
start silently.
"""
from __future__ import annotations

import logging
from pathlib import Path

from orchestration.rag.store import PgVectorStore

logger = logging.getLogger(__name__)

MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"


def _migration_files(directory: Path = MIGRATIONS_DIR) -> list[Path]:
    """Return *.sql migrations sorted by filename (so 001 runs before 002)."""
    if not directory.is_dir():
        logger.error("rag-migrate: migrations dir missing: %s", directory)
        raise FileNotFoundError(directory)
    return sorted(directory.glob("*.sql"))


async def apply_migrations(
    store: PgVectorStore, directory: Path = MIGRATIONS_DIR,
) -> list[str]:
    """Run every migration against ``store``'s pool. Returns names applied.

    Each file is executed in its own transaction; the runner stops loudly on
    the first failure so a bad migration is obvious rather than partially
    swallowed.
    """
    files = _migration_files(directory)
    if not files:
        logger.warning("rag-migrate: no .sql files in %s", directory)
        return []
    pool = await store._pool_or_connect()  # noqa: SLF001
    applied: list[str] = []
    for path in files:
        try:
            sql = path.read_text(encoding="utf-8")
        except OSError as exc:
            logger.error("rag-migrate: cannot read %s: %s", path.name, exc)
            raise
        try:
            async with pool.acquire() as conn:
                async with conn.transaction():
                    await conn.execute(sql)
        except Exception as exc:
            logger.error("rag-migrate: %s failed: %s", path.name, exc)
            raise
        applied.append(path.name)
        logger.info("rag-migrate: applied %s", path.name)
    return applied
