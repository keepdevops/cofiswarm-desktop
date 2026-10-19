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
LISTING_TIME_FMT = "%Y-%m-%d %H:%M:%S"  # seconds: IDs differ only in their epoch-ms tail
MAX_CANDIDATES = 10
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


def _parse(source_path: str) -> tuple[str, str]:
    """split_source for rows read from the store: a bad row is a user-facing error."""
    try:
        return split_source(source_path)
    except ValueError as exc:
        logger.error("rag export: bad source row in store: %s", exc)
        raise ExportError(f"store holds a {exc}") from exc


def format_time(ts: datetime) -> str:
    return ts.astimezone().strftime(TIME_FMT)


def sessions_by_latest(sources: Sequence[SourceRow]) -> list[tuple[str, datetime]]:
    """Distinct session IDs with their newest update, newest first."""
    latest: dict[str, datetime] = {}
    for s in sources:
        sid, _ = _parse(s.source_path)
        if sid not in latest or s.latest > latest[sid]:
            latest[sid] = s.latest
    return sorted(latest.items(), key=lambda kv: kv[1], reverse=True)


def session_listing(sources: Sequence[SourceRow], limit: int = MAX_CANDIDATES) -> str:
    """Newest sessions first, with seconds and agent names, capped at `limit`."""
    agents: dict[str, set[str]] = {}
    for s in sources:
        sid, agent = _parse(s.source_path)
        agents.setdefault(sid, set()).add(agent)
    sessions = sessions_by_latest(sources)
    lines = [f"  {sid}  (updated {ts.astimezone().strftime(LISTING_TIME_FMT)}; "
             f"agents: {', '.join(sorted(agents[sid]))})" for sid, ts in sessions[:limit]]
    if len(sessions) > limit:
        lines.append(f"  … and {len(sessions) - limit} more")
    return "\n".join(lines)


def resolve_session(prefix: str, sources: Sequence[SourceRow]) -> str:
    """The one session `prefix` names; an exact ID wins over longer matches."""
    sessions = [sid for sid, _ in sessions_by_latest(sources) if sid.startswith(prefix)]
    if not sessions:
        raise ExportError(f"no swarm session matches {prefix!r}")
    if prefix in sessions:
        return prefix
    if len(sessions) > 1:
        listing = session_listing([s for s in sources
                                   if _parse(s.source_path)[0].startswith(prefix)])
        raise ExportError(f"{prefix!r} matches {len(sessions)} sessions; use more characters:\n{listing}")
    return sessions[0]


def reassemble(chunks: Sequence[ChunkRow]) -> tuple[str, tuple[tuple[int, int], ...]]:
    """Rebuild one source's text from its overlapping window chunks.

    Window chunks overlap and record 1-based line_start/line_end, so lines
    already emitted are skipped. A chunk without line metadata is appended
    whole. Missing ranges become a visible marker, never a silent join.

    Limitation: chunk_text picks its splitter by the source_path extension, so
    an agent ID ending in .py/.js/.ts/.c/.h/.cpp (etc.) gets an AST or brace
    chunker instead of the window one. Those chunks carry no line metadata and
    are appended whole; the brace chunkers drop text between blocks, so such an
    export can be incomplete. Configured agent names do not hit this.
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


def current_chunks(rows: Sequence[ChunkRow]) -> list[ChunkRow]:
    """Drop chunks left over from an earlier, longer answer.

    Ingest upserts ON CONFLICT (source_path, chunk_idx) and never deletes the
    old higher chunk_idx rows, so a shorter re-run leaves a stale tail. Every
    chunk carries the sha256 of the whole answer it came from, and chunk_idx 0
    is rewritten on every ingest, so its hash names the current answer. Rows
    without a hash (older data) are kept unchanged.
    """
    current = min(rows, key=lambda c: c.chunk_idx).content_hash
    if current is None:
        return list(rows)
    kept = [c for c in rows if c.content_hash == current]
    if len(kept) < len(rows):
        logger.warning("rag export: %s: dropped %d stale chunk(s) from an earlier answer",
                       rows[0].source_path, len(rows) - len(kept))
    return kept


def build_notes(chunks: Sequence[ChunkRow], agents: Sequence[str] | None = None) -> list[AgentNotes]:
    """One AgentNotes per agent: oldest update first, or exactly `agents`."""
    by_source: dict[str, list[ChunkRow]] = {}
    for c in chunks:
        by_source.setdefault(c.source_path, []).append(c)
    notes: dict[str, AgentNotes] = {}
    for source, rows in by_source.items():
        _, agent = _parse(source)
        rows = current_chunks(rows)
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
