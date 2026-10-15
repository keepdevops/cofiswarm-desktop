# RAG Session Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `brewctl rag export <session>` writes one swarm session's agent notes from pgvector as reviewable Markdown, so OpenHands can build from them.

**Architecture:** Three small modules under `ccc_inf/orchestration/rag/`: a SELECT-only pgvector reader (`session_reader.py`), pure rebuild and render logic (`session_export.py`), and the command (`session_export_cli.py`: validation, orchestration, file output). `brewctl` gains an `export` subcommand that calls `run_export`. Nothing writes to the store; no embedder, swarm or sidecar is needed.

**Tech Stack:** Python 3.11 (conda `mlx-env`), asyncpg, pydantic v2, pytest, pgvector (Docker).

**Spec:** `docs/superpowers/specs/2026-09-28-rag-session-export-design.md`

## Global Constraints

- Files stay within 250–300 lines; new modules here target ≤ 150 each. `ccc_inf/orchestration/rag/store.py` (319 lines) must not grow.
- No silent failures: every `except` logs via `logger.error`/`logger.warning`; no empty `except`/`pass`.
- Validate external input with pydantic at the CLI boundary.
- Read-only: SELECT statements only. Never import or call store write paths.
- RAG is pgvector here, not sqlite-vec. Do not touch embedders.
- Session prefix and agent names must match `[A-Za-z0-9._-]` (`SAFE_SEG_RE` in `rag/service.py`); prefix ≥ 4 characters.
- `ccc_scripts/brewctl` and `ccc_scripts/brewctl.py` are two tracked, byte-identical copies (not a symlink). Edit `brewctl.py`, then copy it over `brewctl`.
- Run Python tests from `ccc_code/cpp/yyyyy`: `python3 -m pytest tests/<file> -q` (`tests/conftest.py` puts `ccc_inf` on `sys.path`).
- End commit messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## File Structure

| File | Responsibility |
|---|---|
| Create `ccc_inf/orchestration/rag/session_reader.py` | `SourceRow`, `ChunkRow`, `SessionReader` protocol, `PgSessionReader` (own asyncpg pool, SELECT-only) |
| Create `ccc_inf/orchestration/rag/session_export.py` | Pure: `ExportError`, `AgentNotes`, `split_source`, `format_time`, `sessions_by_latest`, `resolve_session`, `reassemble`, `build_notes`, `render_markdown` |
| Create `ccc_inf/orchestration/rag/session_export_cli.py` | `ExportRequest` (pydantic), `parse_agents`, `check_output`, `write_output`, `export_session`, `run_export` |
| Modify `ccc_scripts/brewctl.py` (+ copy to `ccc_scripts/brewctl`) | `rag export` subparser + early dispatch + docstring line |
| Create `ccc_code/cpp/yyyyy/tests/test_rag_session_reader.py` | Reader SQL/params and row mapping with a fake pool |
| Create `ccc_code/cpp/yyyyy/tests/test_rag_session_export.py` | Pure logic, including a round-trip through the real chunker |
| Create `ccc_code/cpp/yyyyy/tests/test_rag_session_export_cli.py` | Command behaviour with a fake reader; `brewctl` wiring; copies identical |
| Modify `CLAUDE.md`, `docs/rag-history-only.md` | Document the command and workflow |
| Modify `~/.claude/skills/matrix-rag/SKILL.md` | Add the command (outside the repo: edit, don't commit) |

---

### Task 1: Read-only session reader

**Files:**
- Create: `ccc_inf/orchestration/rag/session_reader.py`
- Test: `ccc_code/cpp/yyyyy/tests/test_rag_session_reader.py`

**Interfaces:**
- Consumes: `DEFAULT_DSN` from `orchestration.rag.store`.
- Produces:
  - `AGENT_PREFIX = "agent://"`
  - `like_escape(text: str) -> str`
  - `@dataclass(frozen=True) SourceRow(source_path: str, latest: datetime)`
  - `@dataclass(frozen=True) ChunkRow(source_path: str, chunk_idx: int, content: str, line_start: int | None, line_end: int | None, created_at: datetime)`
  - `class SessionReader(Protocol)`: `async list_sources(session_prefix: str) -> list[SourceRow]` (newest first; `""` = all sessions), `async fetch_chunks(session_id: str) -> list[ChunkRow]` (ordered by `source_path, chunk_idx`), `async close() -> None`
  - `class PgSessionReader(dsn: str = DEFAULT_DSN)` implementing `SessionReader`

- [ ] **Step 1: Write the failing tests**

Create `ccc_code/cpp/yyyyy/tests/test_rag_session_reader.py`:

```python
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
         "metadata": json.dumps({"line_start": 1, "line_end": 60}), "created_at": T0},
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
        ChunkRow("agent://s1/architect", 0, "a", 1, 60, T0),
        ChunkRow("agent://s1/security", 0, "b", None, None, T0),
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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd ccc_code/cpp/yyyyy && python3 -m pytest tests/test_rag_session_reader.py -q`
Expected: FAIL at collection with `ModuleNotFoundError: No module named 'orchestration.rag.session_reader'`

- [ ] **Step 3: Write the implementation**

Create `ccc_inf/orchestration/rag/session_reader.py`:

```python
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

from .store import DEFAULT_DSN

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
                logger.error("rag export: cannot connect to %s: %s", self.dsn, exc)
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
                                r["created_at"]))
        return out

    async def close(self) -> None:
        if self._pool is not None:
            await self._pool.close()
            self._pool = None
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd ccc_code/cpp/yyyyy && python3 -m pytest tests/test_rag_session_reader.py -q`
Expected: `6 passed`

- [ ] **Step 5: Commit**

```bash
git add ccc_inf/orchestration/rag/session_reader.py ccc_code/cpp/yyyyy/tests/test_rag_session_reader.py
git commit -m "Add read-only pgvector reader for RAG session export

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Rebuild and render (pure logic)

**Files:**
- Create: `ccc_inf/orchestration/rag/session_export.py`
- Test: `ccc_code/cpp/yyyyy/tests/test_rag_session_export.py`

**Interfaces:**
- Consumes: `AGENT_PREFIX`, `ChunkRow`, `SourceRow` from Task 1; `chunk_text(source_path, text)` from `orchestration.rag.chunker` (tests only).
- Produces:
  - `class ExportError(Exception)`: user-facing failure; message printed as-is
  - `@dataclass(frozen=True) AgentNotes(agent: str, source_path: str, updated: datetime, text: str, gaps: tuple[tuple[int, int], ...] = ())`
  - `split_source(source_path: str) -> tuple[str, str]`: `(session_id, agent)`; `ValueError` if not `agent://<s>/<a>`
  - `format_time(ts: datetime) -> str`: local time, `"%Y-%m-%d %H:%M"`
  - `sessions_by_latest(sources: Sequence[SourceRow]) -> list[tuple[str, datetime]]`: newest first
  - `resolve_session(prefix: str, sources: Sequence[SourceRow]) -> str`
  - `GAP_MARKER: str` and `reassemble(chunks: Sequence[ChunkRow]) -> tuple[str, tuple[tuple[int, int], ...]]`
  - `build_notes(chunks: Sequence[ChunkRow], agents: Sequence[str] | None = None) -> list[AgentNotes]`
  - `render_markdown(session_id: str, notes: Sequence[AgentNotes], exported_at: datetime) -> str`

- [ ] **Step 1: Write the failing tests**

Create `ccc_code/cpp/yyyyy/tests/test_rag_session_export.py`:

```python
"""Pure session-export logic: rebuild text from chunks, pick the session,
order agents, render Markdown. The round-trip tests use the REAL chunker, so
a change to its window/overlap contract breaks them loudly.
"""
from __future__ import annotations

import random
from datetime import datetime, timedelta, timezone

import pytest

from orchestration.rag.chunker import chunk_text
from orchestration.rag.session_export import (
    AgentNotes, ExportError, GAP_MARKER, build_notes, format_time, reassemble,
    render_markdown, resolve_session, split_source,
)
from orchestration.rag.session_reader import ChunkRow, SourceRow

T0 = datetime(2026, 9, 28, 12, 0, tzinfo=timezone.utc)
TEXT = "\n".join(f"line {i}" for i in range(1, 151))  # 150 lines → 3 overlapping windows


def _rows(source, text, created=T0):
    return [ChunkRow(c.source_path, c.chunk_idx, c.content, c.metadata.get("line_start"),
                     c.metadata.get("line_end"), created)
            for c in chunk_text(source, text)]


def test_split_source():
    assert split_source("agent://3f9a12bc-77/architect") == ("3f9a12bc-77", "architect")
    with pytest.raises(ValueError):
        split_source("file:///x.py")
    with pytest.raises(ValueError):
        split_source("agent://no-agent")


def test_reassemble_round_trips_overlapping_windows():
    rows = _rows("agent://s1/architect", TEXT)
    assert len(rows) == 3  # guards the fixture: overlap must actually be exercised
    assert reassemble(rows) == (TEXT, ())


def test_reassemble_sorts_by_chunk_idx():
    rows = _rows("agent://s1/architect", TEXT)
    random.Random(7).shuffle(rows)
    assert reassemble(rows)[0] == TEXT


def test_reassemble_single_chunk():
    assert reassemble(_rows("agent://s1/a", "only\ntwo lines")) == ("only\ntwo lines", ())


def test_reassemble_marks_missing_lines_instead_of_joining():
    first, _middle, last = _rows("agent://s1/architect", TEXT)  # lines 1-60, 53-112, 105-150
    text, gaps = reassemble([first, last])
    assert gaps == ((61, 104),)
    assert GAP_MARKER.format(start=61, end=104) in text
    assert text.startswith("line 1\n") and text.endswith("line 150")
    assert "line 60\n" + GAP_MARKER.format(start=61, end=104) + "\nline 105" in text


def _src(session, agent, minutes):
    return SourceRow(f"agent://{session}/{agent}", T0 + timedelta(minutes=minutes))


def test_resolve_session_unique_prefix():
    assert resolve_session("3f9a", [_src("3f9a12bc", "architect", 0)]) == "3f9a12bc"


def test_resolve_session_exact_id_beats_longer_matches():
    sources = [_src("abcd", "architect", 0), _src("abcd1234", "architect", 5)]
    assert resolve_session("abcd", sources) == "abcd"


def test_resolve_session_ambiguous_lists_candidates():
    sources = [_src("abcd1111", "architect", 0), _src("abcd2222", "security", 5)]
    with pytest.raises(ExportError) as err:
        resolve_session("abcd", sources)
    assert "abcd1111" in str(err.value) and "abcd2222" in str(err.value)


def test_resolve_session_no_match():
    with pytest.raises(ExportError, match="no swarm session matches"):
        resolve_session("zzzz", [_src("abcd1111", "architect", 0)])


def _session_chunks():
    return (_rows("agent://s1/security", "sec notes", T0 + timedelta(minutes=9))
            + _rows("agent://s1/architect", "arch notes", T0))


def test_build_notes_orders_oldest_update_first():
    notes = build_notes(_session_chunks())
    assert [n.agent for n in notes] == ["architect", "security"]
    assert notes[0] == AgentNotes("architect", "agent://s1/architect", T0, "arch notes", ())


def test_build_notes_follows_requested_agent_order():
    assert [n.agent for n in build_notes(_session_chunks(), ["security", "architect"])] == \
        ["security", "architect"]


def test_build_notes_unknown_agent_lists_available():
    with pytest.raises(ExportError) as err:
        build_notes(_session_chunks(), ["reviewer"])
    assert "reviewer" in str(err.value) and "architect, security" in str(err.value)


def test_render_markdown():
    notes = build_notes(_session_chunks())
    md = render_markdown("s1", notes, T0)
    assert md.startswith("# Swarm session s1\n")
    assert f"Exported from cofiswarm RAG on {format_time(T0)}" in md
    assert "review and edit before using as a spec" in md
    assert "your prompts are not stored" in md
    assert "Agents found: architect, security." in md
    assert md.index("## architect") < md.index("## security")
    assert f"_updated {format_time(T0)} · agent://s1/architect_" in md
    assert "\n\narch notes\n" in md
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd ccc_code/cpp/yyyyy && python3 -m pytest tests/test_rag_session_export.py -q`
Expected: FAIL at collection with `ModuleNotFoundError: No module named 'orchestration.rag.session_export'`

- [ ] **Step 3: Write the implementation**

Create `ccc_inf/orchestration/rag/session_export.py`:

```python
"""Rebuild a swarm session's agent notes from RAG chunks and render Markdown.

Pure functions, no I/O (the command is session_export_cli.py). Spec:
docs/superpowers/specs/2026-09-28-rag-session-export-design.md
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Sequence

from .session_reader import AGENT_PREFIX, ChunkRow, SourceRow

logger = logging.getLogger(__name__)

TIME_FMT = "%Y-%m-%d %H:%M"
GAP_MARKER = "[… lines {start}–{end} missing from store …]"
HEADER = """# Swarm session {session}

> Exported from cofiswarm RAG on {exported}. Unverified output from
> local models: review and edit before using as a spec.
> Contains each agent's latest response in this session; your prompts are not stored.
> Agents found: {agents}.
"""


class ExportError(Exception):
    """A user-facing export failure; the message is printed as-is."""


@dataclass(frozen=True)
class AgentNotes:
    agent: str
    source_path: str
    updated: datetime
    text: str
    gaps: tuple[tuple[int, int], ...] = ()


def split_source(source_path: str) -> tuple[str, str]:
    """'agent://<session>/<agent>' -> (session, agent)."""
    if not source_path.startswith(AGENT_PREFIX):
        raise ValueError(f"not an agent:// source: {source_path!r}")
    session, sep, agent = source_path[len(AGENT_PREFIX):].partition("/")
    if not (sep and session and agent):
        raise ValueError(f"malformed agent:// source: {source_path!r}")
    return session, agent


def format_time(ts: datetime) -> str:
    return ts.astimezone().strftime(TIME_FMT)


def sessions_by_latest(sources: Sequence[SourceRow]) -> list[tuple[str, datetime]]:
    """Distinct session IDs with their newest update, newest first."""
    latest: dict[str, datetime] = {}
    for s in sources:
        sid, _ = split_source(s.source_path)
        if sid not in latest or s.latest > latest[sid]:
            latest[sid] = s.latest
    return sorted(latest.items(), key=lambda kv: kv[1], reverse=True)


def resolve_session(prefix: str, sources: Sequence[SourceRow]) -> str:
    """The one session `prefix` names; an exact ID wins over longer matches."""
    sessions = [(sid, ts) for sid, ts in sessions_by_latest(sources) if sid.startswith(prefix)]
    if not sessions:
        raise ExportError(f"no swarm session matches {prefix!r}")
    if any(sid == prefix for sid, _ in sessions):
        return prefix
    if len(sessions) > 1:
        listing = "\n".join(f"  {sid}  (updated {format_time(ts)})" for sid, ts in sessions)
        raise ExportError(f"{prefix!r} matches {len(sessions)} sessions; use more characters:\n{listing}")
    return sessions[0][0]


def reassemble(chunks: Sequence[ChunkRow]) -> tuple[str, tuple[tuple[int, int], ...]]:
    """Rebuild one source's text from its overlapping window chunks.

    Window chunks overlap and record 1-based line_start/line_end, so lines
    already emitted are skipped. A chunk without line metadata is appended
    whole. Missing ranges become a visible marker, never a silent join.
    """
    lines: list[str] = []
    gaps: list[tuple[int, int]] = []
    next_line = 1  # 1-based number of the next original line to emit
    for c in sorted(chunks, key=lambda c: c.chunk_idx):
        body = c.content.split("\n")
        if c.line_start is None:
            lines.extend(body)
            continue
        if c.line_start > next_line:
            gaps.append((next_line, c.line_start - 1))
            lines.append(GAP_MARKER.format(start=next_line, end=c.line_start - 1))
            next_line = c.line_start
        lines.extend(body[next_line - c.line_start:])
        next_line = max(next_line, c.line_start + len(body))
    if gaps:
        logger.warning("rag export: %s is missing line ranges %s", chunks[0].source_path, gaps)
    return "\n".join(lines), tuple(gaps)


def build_notes(chunks: Sequence[ChunkRow], agents: Sequence[str] | None = None) -> list[AgentNotes]:
    """One AgentNotes per agent: oldest update first, or exactly `agents`."""
    by_source: dict[str, list[ChunkRow]] = {}
    for c in chunks:
        by_source.setdefault(c.source_path, []).append(c)
    notes: dict[str, AgentNotes] = {}
    for source, rows in by_source.items():
        _, agent = split_source(source)
        text, gaps = reassemble(rows)
        notes[agent] = AgentNotes(agent, source, max(r.created_at for r in rows), text, gaps)
    if agents is None:
        return sorted(notes.values(), key=lambda n: (n.updated, n.agent))
    missing = [a for a in agents if a not in notes]
    if missing:
        raise ExportError(f"agent(s) not in this session: {', '.join(missing)}; "
                          f"available: {', '.join(sorted(notes)) or '(none)'}")
    return [notes[a] for a in agents]


def render_markdown(session_id: str, notes: Sequence[AgentNotes], exported_at: datetime) -> str:
    parts = [HEADER.format(session=session_id, exported=format_time(exported_at),
                           agents=", ".join(n.agent for n in notes) or "none")]
    for n in notes:
        parts.append(f"## {n.agent}\n_updated {format_time(n.updated)} · {n.source_path}_\n\n"
                     f"{n.text.rstrip()}\n")
    return "\n".join(parts)
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd ccc_code/cpp/yyyyy && python3 -m pytest tests/test_rag_session_export.py -q`
Expected: `13 passed`

- [ ] **Step 5: Commit**

```bash
git add ccc_inf/orchestration/rag/session_export.py ccc_code/cpp/yyyyy/tests/test_rag_session_export.py
git commit -m "Add session rebuild and Markdown render for RAG export

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: The export command (validation, orchestration, file output)

**Files:**
- Create: `ccc_inf/orchestration/rag/session_export_cli.py`
- Test: `ccc_code/cpp/yyyyy/tests/test_rag_session_export_cli.py`

**Interfaces:**
- Consumes: Task 1 (`PgSessionReader`, `SessionReader`, `SourceRow`, `ChunkRow`); Task 2 (`ExportError`, `build_notes`, `format_time`, `render_markdown`, `resolve_session`, `sessions_by_latest`).
- Produces:
  - `class ExportRequest(BaseModel)`: `session: str`, `agents: list[str] | None`, `output: Path | None`, `force: bool`
  - `parse_agents(csv: str | None) -> list[str] | None`
  - `check_output(output: Path | None, force: bool) -> None` (raises `ExportError`)
  - `write_output(markdown: str, output: Path | None) -> None`
  - `async export_session(req: ExportRequest, reader: SessionReader, now: datetime) -> str`
  - `run_export(session: str, agents_csv: str | None, output: Path | None, force: bool, reader_factory: Callable[[], SessionReader] = PgSessionReader) -> int`: exit 0 ok, 1 export or DB failure, 2 invalid input

- [ ] **Step 1: Write the failing tests**

Create `ccc_code/cpp/yyyyy/tests/test_rag_session_export_cli.py`:

```python
"""run_export: the `brewctl rag export` command, driven with a fake reader."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from orchestration.rag.session_export_cli import run_export
from orchestration.rag.session_reader import ChunkRow, SourceRow

T0 = datetime(2026, 9, 28, 12, 0, tzinfo=timezone.utc)


class FakeReader:
    def __init__(self, chunks=(), fail=None):
        self.chunks, self.fail = list(chunks), fail
        self.queried, self.closed = [], False

    async def list_sources(self, prefix):
        self.queried.append(prefix)
        if self.fail:
            raise self.fail
        latest = {}
        for c in self.chunks:
            latest[c.source_path] = max(latest.get(c.source_path, c.created_at), c.created_at)
        rows = [SourceRow(s, t) for s, t in latest.items()
                if s[len("agent://"):].startswith(prefix)]
        return sorted(rows, key=lambda r: r.latest, reverse=True)

    async def fetch_chunks(self, session_id):
        return [c for c in self.chunks if c.source_path.startswith(f"agent://{session_id}/")]

    async def close(self):
        self.closed = True


def _chunk(session, agent, text, minutes=0):
    return ChunkRow(f"agent://{session}/{agent}", 0, text, 1, text.count("\n") + 1,
                    T0 + timedelta(minutes=minutes))


SESSION = [_chunk("3f9a12bc", "architect", "design notes"),
           _chunk("3f9a12bc", "security", "threat notes", 5)]


def _run(reader, session="3f9a", agents=None, output=None, force=False):
    return run_export(session, agents, output, force, reader_factory=lambda: reader)


def test_prints_markdown_to_stdout_by_default(capsys):
    reader = FakeReader(SESSION)
    assert _run(reader) == 0
    out = capsys.readouterr().out
    assert out.startswith("# Swarm session 3f9a12bc\n")
    assert "design notes" in out and "threat notes" in out
    assert reader.closed


def test_writes_file_and_creates_parent_dirs(tmp_path, capsys):
    target = tmp_path / "docs" / "swarm" / "plan.md"
    assert _run(FakeReader(SESSION), output=target) == 0
    assert target.read_text().startswith("# Swarm session 3f9a12bc\n")
    assert capsys.readouterr().out == ""


def test_refuses_to_overwrite_without_force_and_never_queries(tmp_path, capsys):
    target = tmp_path / "plan.md"
    target.write_text("my edited notes")
    reader = FakeReader(SESSION)
    assert _run(reader, output=target) == 1
    assert target.read_text() == "my edited notes"
    assert reader.queried == []  # fails fast, before touching the database
    assert "--force" in capsys.readouterr().err


def test_force_replaces_existing_file(tmp_path):
    target = tmp_path / "plan.md"
    target.write_text("old")
    assert _run(FakeReader(SESSION), output=target, force=True) == 0
    assert target.read_text().startswith("# Swarm session")


def test_agents_filter_and_order(capsys):
    assert _run(FakeReader(SESSION), agents="security, architect") == 0
    out = capsys.readouterr().out
    assert out.index("## security") < out.index("## architect")


def test_invalid_inputs_exit_2(capsys):
    reader = FakeReader(SESSION)
    assert _run(reader, session="3f9") == 2        # too short
    assert _run(reader, session="3f9a/../") == 2   # outside the stored charset
    assert _run(reader, agents="arch/itect") == 2
    assert _run(reader, agents=" , ") == 2         # empty list
    assert reader.queried == []
    assert "invalid input" in capsys.readouterr().err


def test_no_match_lists_recent_sessions(capsys):
    reader = FakeReader(SESSION + [_chunk("77aa00ff", "architect", "x", 9)])
    assert _run(reader, session="zzzz") == 1
    err = capsys.readouterr().err
    assert "no swarm session matches 'zzzz'" in err
    assert err.index("77aa00ff") < err.index("3f9a12bc")  # newest first


def test_ambiguous_prefix_exits_1(capsys):
    reader = FakeReader(SESSION + [_chunk("3f9a99ff", "architect", "x")])
    assert _run(reader, session="3f9a") == 1
    assert "matches 2 sessions" in capsys.readouterr().err


def test_unreachable_database_points_at_health_check(capsys, caplog):
    reader = FakeReader(fail=ConnectionRefusedError("refused"))
    assert _run(reader) == 1
    assert "brewctl rag health" in capsys.readouterr().err
    assert "cannot read pgvector" in caplog.text
    assert reader.closed
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd ccc_code/cpp/yyyyy && python3 -m pytest tests/test_rag_session_export_cli.py -q`
Expected: FAIL at collection with `ModuleNotFoundError: No module named 'orchestration.rag.session_export_cli'`

- [ ] **Step 3: Write the implementation**

Create `ccc_inf/orchestration/rag/session_export_cli.py`:

```python
"""`brewctl rag export`: validate input, read one session, render, write.

Spec: docs/superpowers/specs/2026-09-28-rag-session-export-design.md
"""
from __future__ import annotations

import asyncio
import logging
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import asyncpg
from pydantic import BaseModel, Field, ValidationError, field_validator

from .session_export import (
    ExportError, build_notes, format_time, render_markdown, resolve_session,
    sessions_by_latest,
)
from .session_reader import PgSessionReader, SessionReader

logger = logging.getLogger(__name__)

# What ingest keeps in a session/agent segment (SAFE_SEG_RE in rag/service.py).
SEGMENT = r"^[A-Za-z0-9._-]+$"
RECENT_SESSIONS = 5
DB_ERRORS = (OSError, asyncpg.PostgresError, asyncpg.InterfaceError)


class ExportRequest(BaseModel):
    session: str = Field(min_length=4, pattern=SEGMENT)
    agents: list[str] | None = None
    output: Path | None = None
    force: bool = False

    @field_validator("agents")
    @classmethod
    def _agent_names(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        if not value:
            raise ValueError("--agents names no agents")
        bad = [a for a in value if not re.fullmatch(SEGMENT, a)]
        if bad:
            raise ValueError(f"invalid agent name(s): {bad}")
        return value


def parse_agents(csv: str | None) -> list[str] | None:
    if csv is None:
        return None
    return [a.strip() for a in csv.split(",") if a.strip()]


def check_output(output: Path | None, force: bool) -> None:
    """Refuse up front to clobber an existing file (it may hold edited notes)."""
    if output is not None and output.expanduser().exists() and not force:
        raise ExportError(f"{output} already exists; it may hold your edits. "
                          "Re-run with --force to replace it.")


def write_output(markdown: str, output: Path | None) -> None:
    if output is None:
        sys.stdout.write(markdown)
        return
    path = output.expanduser()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(markdown, encoding="utf-8")
    print(f"wrote {path}", file=sys.stderr)


async def export_session(req: ExportRequest, reader: SessionReader, now: datetime) -> str:
    matches = await reader.list_sources(req.session)
    if not matches:
        recent = sessions_by_latest(await reader.list_sources(""))[:RECENT_SESSIONS]
        listing = "\n".join(f"  {sid}  (updated {format_time(ts)})" for sid, ts in recent)
        raise ExportError(f"no swarm session matches {req.session!r}. Most recent sessions:\n"
                          f"{listing or '  (store has no agent:// sessions)'}")
    session_id = resolve_session(req.session, matches)
    notes = build_notes(await reader.fetch_chunks(session_id), req.agents)
    if not notes:
        raise ExportError(f"session {session_id} has no stored agent notes")
    return render_markdown(session_id, notes, now)


async def _export_with(factory: Callable[[], SessionReader], req: ExportRequest) -> str:
    reader = factory()
    try:
        return await export_session(req, reader, datetime.now(timezone.utc))
    finally:
        await reader.close()


def run_export(session: str, agents_csv: str | None, output: Path | None, force: bool,
               reader_factory: Callable[[], SessionReader] = PgSessionReader) -> int:
    """Exit code: 0 ok, 1 export or database failure, 2 invalid input."""
    try:
        req = ExportRequest(session=session, agents=parse_agents(agents_csv),
                            output=output, force=force)
    except ValidationError as exc:
        logger.error("rag export: invalid input: %s", exc)
        print(f"rag export: invalid input:\n{exc}", file=sys.stderr)
        return 2
    try:
        check_output(req.output, req.force)
        markdown = asyncio.run(_export_with(reader_factory, req))
        write_output(markdown, req.output)
    except ExportError as exc:
        logger.error("rag export: %s", exc)
        print(f"rag export: {exc}", file=sys.stderr)
        return 1
    except DB_ERRORS as exc:
        logger.error("rag export: cannot read pgvector: %s", exc)
        print(f"rag export: cannot read pgvector ({exc}). "
              "Check it with: ./ccc_scripts/brewctl rag health", file=sys.stderr)
        return 1
    return 0
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd ccc_code/cpp/yyyyy && python3 -m pytest tests/test_rag_session_export_cli.py -q`
Expected: `9 passed`

- [ ] **Step 5: Commit**

```bash
git add ccc_inf/orchestration/rag/session_export_cli.py ccc_code/cpp/yyyyy/tests/test_rag_session_export_cli.py
git commit -m "Add the RAG session export command

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Wire `brewctl rag export` and document it

**Files:**
- Modify: `ccc_scripts/brewctl.py` (docstring near line 13; `rag` subparsers near line 229; dispatch near line 250), then copy to `ccc_scripts/brewctl`
- Modify: `CLAUDE.md` (RAG section), `docs/rag-history-only.md` (append a section)
- Modify (not committed, outside repo): `~/.claude/skills/matrix-rag/SKILL.md`
- Test: append to `ccc_code/cpp/yyyyy/tests/test_rag_session_export_cli.py`

**Interfaces:**
- Consumes: `run_export(session, agents_csv, output, force)` from Task 3.
- Produces: `brewctl rag export <session> [-o PATH] [--agents a,b] [--force]`.

- [ ] **Step 1: Write the failing tests**

Append to `ccc_code/cpp/yyyyy/tests/test_rag_session_export_cli.py`:

```python
# --- brewctl wiring ---------------------------------------------------------
import importlib.machinery
import importlib.util
import sys
from pathlib import Path
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[4] / "ccc_scripts"


def _load_brewctl():
    # brewctl has no .py twin on PATH; load the tracked file by path, unstubbed.
    loader = importlib.machinery.SourceFileLoader("brewctl_export_test", str(SCRIPTS / "brewctl.py"))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


def test_brewctl_rag_export_calls_run_export(tmp_path):
    brewctl = _load_brewctl()
    argv = ["brewctl", "rag", "export", "3f9a12bc", "-o", str(tmp_path / "p.md"),
            "--agents", "architect,security", "--force"]
    with patch.object(sys, "argv", argv), \
         patch("orchestration.rag.session_export_cli.run_export", return_value=0) as run:
        assert brewctl.main() == 0
    run.assert_called_once_with("3f9a12bc", "architect,security", tmp_path / "p.md", True)


def test_brewctl_copies_are_identical():
    # ccc_scripts/brewctl and brewctl.py are separate tracked files, not a symlink.
    assert (SCRIPTS / "brewctl").read_bytes() == (SCRIPTS / "brewctl.py").read_bytes()
```

- [ ] **Step 2: Run the tests to verify the wiring test fails**

Run: `cd ccc_code/cpp/yyyyy && python3 -m pytest tests/test_rag_session_export_cli.py -q`
Expected: `test_brewctl_rag_export_calls_run_export` FAILS (argparse exits with `invalid choice: 'export'`); `test_brewctl_copies_are_identical` passes.

- [ ] **Step 3: Implement the wiring in `ccc_scripts/brewctl.py`**

In the module docstring, after the `brewctl rag delete <path>` line, add:

```
    brewctl rag export <session> Write one session's agent notes as Markdown (-o FILE).
```

After the `rag_sub.add_parser("health", ...)` line, add:

```python
    exp = rag_sub.add_parser("export", help="Export one session's agent notes as Markdown")
    exp.add_argument("session", help="Session ID or unique prefix (Prompt History shows 8 chars)")
    exp.add_argument("-o", "--output", type=Path, default=None, help="Write here instead of stdout")
    exp.add_argument("--agents", default=None, help="Comma-separated agents, in this order")
    exp.add_argument("--force", action="store_true", help="Overwrite an existing -o file")
```

Immediately before `needs_embedder = args.rag_cmd in {"index", "query"}`, add:

```python
    if args.rag_cmd == "export":  # read-only; owns its own pgvector pool
        from orchestration.rag.session_export_cli import run_export
        return run_export(args.session, args.agents, args.output, args.force)
```

Then sync the tracked copy:

```bash
cp ccc_scripts/brewctl.py ccc_scripts/brewctl
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd ccc_code/cpp/yyyyy && python3 -m pytest tests/test_rag_session_reader.py tests/test_rag_session_export.py tests/test_rag_session_export_cli.py tests/test_brewctl_rag.py -q`
Expected: all pass (`6 + 13 + 11` new, plus the existing `test_brewctl_rag.py` tests).

Then check file sizes: `wc -l ccc_scripts/brewctl.py ccc_inf/orchestration/rag/session_*.py`. Expected: `brewctl.py` ≤ 290, each new module ≤ 150.

- [ ] **Step 5: Smoke-test against the real store**

Run: `./ccc_scripts/brewctl rag export zzzz; echo "exit=$?"`
Expected: `rag export: no swarm session matches 'zzzz'. Most recent sessions:` followed by a list (or `(store has no agent:// sessions)`), and `exit=1`. If pgvector is down, the message points at `brewctl rag health`, still `exit=1`.

If `brewctl rag sources` lists any `agent://` session, export its first 8 characters and check the Markdown by eye: `./ccc_scripts/brewctl rag export <8 chars> | head -30`.

- [ ] **Step 6: Document the command**

In `CLAUDE.md`, replace the line

```
RAG ops go through `brewctl rag`: `index` · `query` · `sources` · `delete` · `purge-files` · `health`.
```

with

```
RAG ops go through `brewctl rag`: `index` · `query` · `sources` · `delete` · `purge-files` · `health` · `export`.
`brewctl rag export <session> -o FILE` writes one swarm session's agent notes as Markdown (read-only)
for OpenHands to build from; see `docs/rag-history-only.md`.
```

Append to `docs/rag-history-only.md`:

```markdown
## Plan in swarm, build in OpenHands

1. Plan the feature in the swarm, then note the session ID shown in Prompt History (8 characters are enough).
2. Export: `./ccc_scripts/brewctl rag export <session> -o <repo>/docs/swarm/<feature>.md`
3. Review and edit the file, then point OpenHands at it.

The export contains each agent's **latest** answer in that session, not the
conversation, and none of your prompts. An agent whose answer was byte-identical
to one already stored under another session was skipped at ingest, so it can be
missing; the file header lists the agents found. Output is unverified local-model
text, so treat it as a draft spec. `-o` refuses to overwrite an existing file
unless `--force`.
```

In `~/.claude/skills/matrix-rag/SKILL.md`, under "## Inspect first", after the `rag query` line add:

```
./ccc_scripts/brewctl rag export <session> [-o FILE]   # one session's agent notes as Markdown (read-only)
```

- [ ] **Step 7: Commit (repo files only)**

```bash
git add ccc_scripts/brewctl.py ccc_scripts/brewctl CLAUDE.md docs/rag-history-only.md \
        ccc_code/cpp/yyyyy/tests/test_rag_session_export_cli.py
git commit -m "Wire brewctl rag export and document the OpenHands workflow

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
