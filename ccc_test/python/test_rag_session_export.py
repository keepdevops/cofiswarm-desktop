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


def test_resolve_session_ambiguous_listing_has_seconds_and_agents():
    sources = [SourceRow("agent://abcd1111/architect", T0 + timedelta(seconds=7)),
               SourceRow("agent://abcd1111/security", T0),
               _src("abcd2222", "reviewer", 5)]
    with pytest.raises(ExportError) as err:
        resolve_session("abcd", sources)
    msg = str(err.value)
    assert "matches 2 sessions" in msg
    stamp = (T0 + timedelta(seconds=7)).astimezone().strftime("%Y-%m-%d %H:%M:%S")
    assert f"abcd1111  (updated {stamp}; agents: architect, security)" in msg
    assert "abcd2222" in msg and "agents: reviewer)" in msg


def test_resolve_session_ambiguous_listing_caps_at_ten():
    sources = [_src(f"abcd{i:04d}", "architect", i) for i in range(13)]
    with pytest.raises(ExportError) as err:
        resolve_session("abcd", sources)
    msg = str(err.value)
    assert "matches 13 sessions" in msg
    assert "abcd0012" in msg and "abcd0003" in msg  # newest ten
    assert "abcd0002" not in msg
    assert msg.endswith("  … and 3 more")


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


# --- F1: stale chunks left by a longer, earlier answer ------------------------
def _hashed_rows(source, text, content_hash, created):
    return [ChunkRow(c.source_path, c.chunk_idx, c.content, c.metadata.get("line_start"),
                     c.metadata.get("line_end"), created, content_hash)
            for c in chunk_text(source, text)]


def _reingest(source, old_text, new_text, old_hash="old", new_hash="new"):
    """Mirror store.upsert_chunks: ON CONFLICT (source_path, chunk_idx) replaces the
    rows the new chunking produces and never deletes higher, older chunk_idx rows."""
    rows = {r.chunk_idx: r for r in _hashed_rows(source, old_text, old_hash, T0)}
    for r in _hashed_rows(source, new_text, new_hash, T0 + timedelta(minutes=5)):
        rows[r.chunk_idx] = r
    return list(rows.values())


def _lines(n, word):
    return "\n".join(f"{word} {i}" for i in range(1, n + 1))


@pytest.mark.parametrize("new_len", [104, 110])
def test_build_notes_drops_stale_chunks_from_an_earlier_longer_answer(new_len, caplog):
    source = "agent://s1/architect"
    new_text = _lines(new_len, "new")
    rows = _reingest(source, _lines(200, "old"), new_text)
    stale = len(rows) - len(chunk_text(source, new_text))
    assert stale > 0  # guards the fixture: the upsert really left old tail chunks
    [note] = build_notes(rows)
    assert note.text == new_text
    assert note.gaps == ()
    assert "missing from store" not in note.text
    assert note.updated == T0 + timedelta(minutes=5)
    assert source in caplog.text and f"dropped {stale} stale chunk" in caplog.text


def test_build_notes_keeps_all_chunks_when_hash_is_absent(caplog):
    rows = _rows("agent://s1/architect", TEXT)  # older data: no content_hash
    assert all(r.content_hash is None for r in rows)
    [note] = build_notes(rows)
    assert note.text == TEXT
    assert "stale" not in caplog.text


def test_reassemble_gap_is_logged(caplog):
    first, _middle, last = _rows("agent://s1/architect", TEXT)
    reassemble([first, last])
    assert "agent://s1/architect is missing line ranges [(61, 104)]" in caplog.text


# --- F4: malformed agent:// sources -----------------------------------------
def test_malformed_source_is_an_export_error():
    bad = SourceRow("agent://no-agent", T0)
    with pytest.raises(ExportError, match="agent://no-agent"):
        resolve_session("no-a", [bad])
    with pytest.raises(ExportError, match="agent://s1"):
        build_notes([ChunkRow("agent://s1", 0, "x", 1, 1, T0)])
