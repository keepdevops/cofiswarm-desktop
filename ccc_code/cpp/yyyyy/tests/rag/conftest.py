"""Skip the RAG service tests cleanly when pgvector is not running.

make_app() migrates the vector store on startup, so every test that builds the
aiohttp app (including /embed, which never touches the database itself) needs
the pgvector container. Without it they failed with ConnectionRefusedError on
127.0.0.1:5433, which reads like a product bug. They now skip with the reason
and how to start the database: `./ccc_scripts/brewctl up --no-index`, or
`bash ccc_scripts/rag-docker-compose.sh up -d`.
"""
from __future__ import annotations

import functools
import logging
import socket
from pathlib import Path
from urllib.parse import urlparse

import pytest

from orchestration.rag.store import DEFAULT_DSN

logger = logging.getLogger(__name__)

# Test modules that start the RAG service app (and so need the database).
_NEEDS_DB = {"test_batch_delete_endpoint.py", "test_embed_endpoint.py"}


@functools.lru_cache(maxsize=1)
def _db_unreachable_reason() -> str | None:
    """None if the RAG database accepts TCP connections, else why not."""
    url = urlparse(DEFAULT_DSN)
    host, port = url.hostname or "127.0.0.1", url.port or 5432
    try:
        with socket.create_connection((host, port), timeout=1.0):
            return None
    except OSError as exc:
        logger.warning("RAG database %s:%d unreachable: %s", host, port, exc)
        return (f"pgvector not reachable at {host}:{port} ({exc}); start it with "
                "`./ccc_scripts/brewctl up --no-index` or set RAG_DSN")


@pytest.fixture(autouse=True)
def _require_rag_db(request):
    if Path(str(request.node.fspath)).name in _NEEDS_DB:
        reason = _db_unreachable_reason()
        if reason:
            pytest.skip(reason)
