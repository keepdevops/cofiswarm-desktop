"""RAG unit tests using HashEmbedder + an in-memory store (no Postgres needed)."""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from typing import Sequence

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))

from orchestration.rag import chunk_text, retrieve  # noqa: E402
from orchestration.rag.embed import HashEmbedder  # noqa: E402
from orchestration.rag.store import SearchHit, UpsertRow  # noqa: E402


class InMemoryStore:
    """Cosine-distance ranking over a dict — mirrors PgVectorStore API."""

    def __init__(self) -> None:
        self.rows: list[UpsertRow] = []

    async def upsert_chunks(self, rows: Sequence[UpsertRow]) -> int:
        keys = {(r.source_path, r.chunk_idx) for r in rows}
        self.rows = [r for r in self.rows if (r.source_path, r.chunk_idx) not in keys]
        self.rows.extend(rows)
        return len(rows)

    async def find_source_by_hash(self, content_hash, exclude_path=None):
        for r in self.rows:
            if r.metadata.get("content_hash") == content_hash \
                    and r.source_path != exclude_path:
                return r.source_path
        return None

    async def search(self, query_vec: Sequence[float], k: int = 3,
                     sources: Sequence[str] | None = None) -> list[SearchHit]:
        def cos(a: Sequence[float], b: Sequence[float]) -> float:
            return 1.0 - sum(x * y for x, y in zip(a, b))
        pool = self.rows if sources is None else [
            r for r in self.rows if r.source_path in set(sources)
        ]
        ranked = sorted(
            ((cos(query_vec, r.embedding), r) for r in pool),
            key=lambda p: p[0],
        )[:k]
        return [
            SearchHit(
                id=i,
                source_path=r.source_path,
                chunk_idx=r.chunk_idx,
                content=r.content,
                metadata=r.metadata,
                distance=d,
            )
            for i, (d, r) in enumerate(ranked)
        ]


def test_chunker_python_splits_functions():
    src = """
def alpha():
    return 1

def beta(x):
    return x + 1

class Gamma:
    def m(self): pass
"""
    chunks = chunk_text("x.py", src)
    names = sorted(c.metadata["name"] for c in chunks)
    assert names == ["Gamma", "alpha", "beta"]


def test_chunker_cpp_finds_functions():
    src = """
int add(int a, int b) {
    return a + b;
}

void greet(const std::string& name) {
    std::cout << name;
}
"""
    chunks = chunk_text("x.cpp", src)
    names = {c.metadata["name"] for c in chunks}
    assert {"add", "greet"} <= names


def test_chunker_fallback_window_for_unknown():
    text = "\n".join(f"line {i}" for i in range(200))
    chunks = chunk_text("x.notes", text)
    assert len(chunks) > 1
    assert all(c.metadata["lang"] == "text" for c in chunks)


def test_retrieve_round_trip():
    async def run():
        store = InMemoryStore()
        emb = HashEmbedder()
        docs = [
            ("a.py", 0, "parse url string into components"),
            ("b.py", 0, "compute sha256 hash of binary data"),
            ("c.py", 0, "render react component tree"),
        ]
        vecs = await emb.embed([d[2] for d in docs])
        rows = [UpsertRow(d[0], d[1], d[2], v, {}) for d, v in zip(docs, vecs)]
        await store.upsert_chunks(rows)

        hits = await retrieve("parse url string", embedder=emb, store=store, k=1)
        assert len(hits) == 1
        # HashEmbedder is token-based; exact-token-overlap doc should win.
        assert hits[0].source_path == "a.py"

    asyncio.run(run())


def test_apply_migrations_runs_all_sql_in_order():
    from orchestration.rag.migrate import apply_migrations, _migration_files  # noqa: E402

    class _Conn:
        def __init__(self, sink):
            self.sink = sink

        def transaction(self):
            conn = self

            class _Tx:
                async def __aenter__(self_):  # noqa: N805
                    return conn

                async def __aexit__(self_, *a):  # noqa: N805
                    return False

            return _Tx()

        async def execute(self, sql):
            self.sink.append(sql)

    class _Acq:
        def __init__(self, sink):
            self.sink = sink

        async def __aenter__(self):
            return _Conn(self.sink)

        async def __aexit__(self, *a):
            return False

    class _Pool:
        def __init__(self):
            self.executed: list[str] = []

        def acquire(self):
            return _Acq(self.executed)

    class _FakeStore:
        def __init__(self):
            self.pool = _Pool()

        async def _pool_or_connect(self):
            return self.pool

    async def run():
        store = _FakeStore()
        applied = await apply_migrations(store)
        # Real migrations dir: every file applied, in filename order.
        expected = [p.name for p in _migration_files()]
        assert applied == expected == sorted(expected)
        assert "002_content_hash.sql" in applied
        # The content-hash index migration actually reached the DB.
        assert any("content_hash" in sql for sql in store.pool.executed)

    asyncio.run(run())


def test_content_dedup_skips_identical_under_new_path():
    from orchestration.rag.service import _embed_and_upsert  # noqa: E402

    async def run():
        store = InMemoryStore()
        emb = HashEmbedder()
        text = "def alpha():\n    return 1\n"

        # First ingest writes chunks and stamps the content hash.
        first, dup = await _embed_and_upsert("agent://s1/foreman", text, emb, store)
        assert first > 0 and dup is None
        assert all("content_hash" in r.metadata for r in store.rows)

        # Same bytes under a different agent: skipped, points at the original.
        before = len(store.rows)
        second, dup = await _embed_and_upsert("agent://s1/critic", text, emb, store)
        assert second == 0
        assert dup == "agent://s1/foreman"
        assert len(store.rows) == before  # nothing new written

        # Re-running the SAME agent is not a cross-path dup → re-embeds in place.
        again, dup = await _embed_and_upsert("agent://s1/foreman", text, emb, store)
        assert again > 0 and dup is None

    asyncio.run(run())
