"""Types and pure helpers for the pgvector store (store.py).

Split out of store.py to keep each module under the size limit; store.py
re-exports every name here, so `from orchestration.rag.store import ...`
keeps working.
"""
from __future__ import annotations

import logging
import os
from urllib.parse import urlsplit, urlunsplit
from dataclasses import dataclass
from typing import Any, Protocol, Sequence

DEFAULT_DSN = os.environ.get(
    "RAG_DSN", "postgresql://matrix:matrix@127.0.0.1:5433/matrix_rag"
)


def masked_dsn(dsn: str) -> str:
    """The DSN with its password replaced, for logs. RAG_DSN may carry a real one."""
    try:
        parts = urlsplit(dsn)
        if parts.password is None:
            return dsn
        netloc = parts.netloc.replace(f":{parts.password}@", ":***@", 1)
        return urlunsplit(parts._replace(netloc=netloc))
    except ValueError as exc:
        logging.getLogger(__name__).error("rag: cannot parse RAG_DSN for logging: %s", exc)
        return "<unparsable RAG_DSN>"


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
