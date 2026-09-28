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
