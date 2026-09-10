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
                     sources: Sequence[str] | None = None,
                     max_distance: float | None = None) -> list[SearchHit]:
        def cos(a: Sequence[float], b: Sequence[float]) -> float:
            return 1.0 - sum(x * y for x, y in zip(a, b))
        pool = self.rows if sources is None else [
            r for r in self.rows if r.source_path in set(sources)
        ]
        ranked = sorted(
            ((cos(query_vec, r.embedding), r) for r in pool),
            key=lambda p: p[0],
        )
        if max_distance is not None:
            ranked = [p for p in ranked if p[0] <= max_distance]
        ranked = ranked[:k]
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


def test_search_max_distance_drops_off_topic_nearest_hit():
    # Reproduces the cross-session bleed: with only an unrelated chunk in the
    # store, plain k-NN still returns it as "nearest" (it's the only row) —
    # a max_distance cutoff is what actually filters it out as irrelevant.
    async def run():
        store = InMemoryStore()
        emb = HashEmbedder()
        [doc_vec] = await emb.embed(["GPU memory KV cache and VLTM cache cleanup mechanism"])
        await store.upsert_chunks(
            [UpsertRow("agent://old/architect", 0, "kv cache doc", doc_vec, {})]
        )
        [query_vec] = await emb.embed(["indoor quadcopter drone with raspberry pi and lidar"])

        unfiltered = await store.search(query_vec, k=3)
        assert len(unfiltered) == 1  # still "found" — nothing else to rank against

        filtered = await store.search(query_vec, k=3, max_distance=0.6)
        assert filtered == []

    asyncio.run(run())


def test_retrieve_passes_max_distance_through_to_store():
    async def run():
        store = InMemoryStore()
        emb = HashEmbedder()
        [doc_vec] = await emb.embed(["completely unrelated topic about databases"])
        await store.upsert_chunks([UpsertRow("x.md", 0, "unrelated", doc_vec, {})])

        hits = await retrieve("spacecraft propulsion systems laser", embedder=emb,
                              store=store, k=3, max_distance=0.6)
        assert hits == []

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


# ---------------------------------------------------------------------------
# History-only ingest guard — app files can't re-enter the store
# ---------------------------------------------------------------------------

def _row(source_path: str) -> UpsertRow:
    return UpsertRow(source_path=source_path, chunk_idx=0,
                     content="x", embedding=[0.0] * 4, metadata={})


def test_is_history_path_distinguishes_agent_keys():
    from orchestration.rag.store import is_history_path
    assert is_history_path("agent://s1/foreman")
    assert not is_history_path("/Users/caribou/cofiswarmdev/ccc_ui/src/App.js")
    assert not is_history_path("README.md")
    assert not is_history_path(None)


def test_guard_drops_file_paths_by_default(monkeypatch):
    from orchestration.rag.store import PgVectorStore
    monkeypatch.delenv("RAG_ALLOW_FILE_INGEST", raising=False)
    rows = [_row("agent://s1/foreman"), _row("src/App.js"), _row("README.md")]
    kept = PgVectorStore._guard_history_only(rows)
    assert [r.source_path for r in kept] == ["agent://s1/foreman"]


def test_guard_allows_files_when_override_set(monkeypatch):
    from orchestration.rag.store import PgVectorStore
    monkeypatch.setenv("RAG_ALLOW_FILE_INGEST", "1")
    rows = [_row("agent://s1/foreman"), _row("src/App.js")]
    kept = PgVectorStore._guard_history_only(rows)
    assert [r.source_path for r in kept] == ["agent://s1/foreman", "src/App.js"]


def test_upsert_chunks_skips_pool_when_all_blocked(monkeypatch):
    # All-file batch must short-circuit to 0 without ever touching the pool.
    from orchestration.rag.store import PgVectorStore
    monkeypatch.delenv("RAG_ALLOW_FILE_INGEST", raising=False)

    store = PgVectorStore()

    async def _boom():
        raise AssertionError("_pool_or_connect must not be called")

    store._pool_or_connect = _boom  # type: ignore[assignment]
    written = asyncio.run(store.upsert_chunks([_row("src/App.js")]))
    assert written == 0
