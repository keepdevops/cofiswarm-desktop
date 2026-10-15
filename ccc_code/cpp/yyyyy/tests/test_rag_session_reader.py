"""PgSessionReader: SELECT-only access to agent:// sessions in pgvector.

A fake asyncpg pool records every (sql, args) pair, so these tests pin the
query shape and row mapping without a database.
"""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone

import pytest

from orchestration.rag import session_reader
from orchestration.rag.session_reader import (
    ChunkRow, PgSessionReader, SourceRow, like_escape,
)

T0 = datetime(2026, 9, 28, 12, 0, tzinfo=timezone.utc)


class _Conn:
    def __init__(self, rows, calls):
        self._rows, self._calls = rows, calls

    async def fetch(self, sql, *args):
        self._calls.append((sql, args))
        return self._rows


class _Acquire:
    def __init__(self, conn):
        self._conn = conn

    async def __aenter__(self):
        return self._conn

    async def __aexit__(self, *exc):
        return False


class _Pool:
    def __init__(self, rows):
        self.calls, self.closed = [], False
        self._rows = rows

    def acquire(self):
        return _Acquire(_Conn(self._rows, self.calls))

    async def close(self):
        self.closed = True


def _reader(monkeypatch, rows):
    pool = _Pool(rows)

    async def fake_create_pool(dsn, **kw):
        return pool

    monkeypatch.setattr(session_reader.asyncpg, "create_pool", fake_create_pool)
    return PgSessionReader(dsn="postgresql://fake"), pool


def test_like_escape_makes_wildcards_literal():
    assert like_escape("a_b%c\\d") == "a\\_b\\%c\\\\d"


def test_list_sources_matches_session_prefix_only(monkeypatch):
    reader, pool = _reader(monkeypatch, [{"source_path": "agent://ab_c1/architect", "latest": T0}])
    rows = asyncio.run(reader.list_sources("ab_c"))
    sql, args = pool.calls[0]
    assert sql.lstrip().upper().startswith("SELECT")
    assert args == ("agent://ab\\_c%",)
    assert rows == [SourceRow("agent://ab_c1/architect", T0)]


def test_list_sources_empty_prefix_lists_every_session(monkeypatch):
    reader, pool = _reader(monkeypatch, [])
    asyncio.run(reader.list_sources(""))
    assert pool.calls[0][1] == ("agent://%",)


def test_fetch_chunks_scopes_to_one_session_and_parses_metadata(monkeypatch):
    rows = [
        {"source_path": "agent://s1/architect", "chunk_idx": 0, "content": "a",
         "metadata": json.dumps({"line_start": 1, "line_end": 60, "content_hash": "h1"}),
         "created_at": T0},
        {"source_path": "agent://s1/security", "chunk_idx": 0, "content": "b",
         "metadata": {"lang": "text"}, "created_at": T0},
    ]
    reader, pool = _reader(monkeypatch, rows)
    out = asyncio.run(reader.fetch_chunks("s1"))
    sql, args = pool.calls[0]
    assert sql.lstrip().upper().startswith("SELECT")
    assert "ORDER BY source_path, chunk_idx" in " ".join(sql.split())
    assert args == ("agent://s1/%",)
    assert out == [
        ChunkRow("agent://s1/architect", 0, "a", 1, 60, T0, "h1"),
        ChunkRow("agent://s1/security", 0, "b", None, None, T0, None),
    ]


def test_close_releases_the_pool(monkeypatch):
    reader, pool = _reader(monkeypatch, [])
    asyncio.run(reader.list_sources("s1xx"))
    asyncio.run(reader.close())
    assert pool.closed


def test_unreachable_database_logs_and_raises(monkeypatch, caplog):
    async def refuse(dsn, **kw):
        raise ConnectionRefusedError("refused")

    monkeypatch.setattr(session_reader.asyncpg, "create_pool", refuse)
    with pytest.raises(OSError):
        asyncio.run(PgSessionReader(dsn="postgresql://fake").list_sources("s1xx"))
    assert "cannot connect" in caplog.text
