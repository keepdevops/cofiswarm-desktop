"""`brewctl rag export`: validate input, read one session, render, write.

Spec: docs/superpowers/specs/2026-09-28-rag-session-export-design.md
"""
from __future__ import annotations

import asyncio
import logging
import os
import re
import stat
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import asyncpg
from pydantic import BaseModel, Field, ValidationError, field_validator

from .session_export import (
    ExportError, build_notes, render_markdown, resolve_session, session_listing,
)
from .session_reader import PgSessionReader, SessionReader

logger = logging.getLogger(__name__)

# What ingest keeps in a session/agent segment (SAFE_SEG_RE in rag/service.py).
SEGMENT = r"^[A-Za-z0-9._-]+$"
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
        return list(dict.fromkeys(value))  # drop repeats, keep first-given order


def parse_agents(csv: str | None) -> list[str] | None:
    if csv is None:
        return None
    return [a.strip() for a in csv.split(",") if a.strip()]


def check_output(output: Path | None, force: bool) -> None:
    """Refuse up front to clobber an existing file (it may hold edited notes).

    OSError (e.g. EACCES on a parent directory) propagates to the caller."""
    if output is None:
        return
    path = output.expanduser()
    if path.is_dir():
        raise ExportError(f"{output} is a directory; give a file path")
    if path.exists() and not force:
        raise ExportError(f"{output} already exists; it may hold your edits. "
                          "Re-run with --force to replace it.")


def write_output(markdown: str, output: Path | None) -> None:
    if output is None:
        sys.stdout.write(markdown)
        return
    path = output.expanduser()
    path.parent.mkdir(parents=True, exist_ok=True)
    _replace_atomically(path, markdown.encode("utf-8"))
    print(f"wrote {path}", file=sys.stderr)


def _target_mode(path: Path) -> int:
    """Keep an existing file's mode; a new file gets the usual 0666 & ~umask."""
    if path.exists():
        return stat.S_IMODE(path.stat().st_mode)
    umask = os.umask(0)
    os.umask(umask)
    return 0o666 & ~umask


def _replace_atomically(path: Path, data: bytes) -> None:
    """Write a temp file beside `path`, then rename it over `path`, so a failed
    --force write never leaves a truncated copy of the user's edited notes."""
    mode = _target_mode(path)
    tmp = tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.",
                                      suffix=".tmp", delete=False)
    try:
        os.chmod(tmp.name, mode)
        with tmp:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp.name, path)
    except BaseException as exc:
        logger.error("rag export: write to %s failed (%s); removing temp file %s",
                     path, exc, tmp.name)
        tmp.close()
        try:
            os.unlink(tmp.name)
        except OSError as cleanup:
            logger.error("rag export: cannot remove temp file %s: %s", tmp.name, cleanup)
        raise


async def export_session(req: ExportRequest, reader: SessionReader, now: datetime) -> str:
    matches = await reader.list_sources(req.session)
    if not matches:
        listing = session_listing(await reader.list_sources(""))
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
    except ExportError as exc:
        logger.error("rag export: %s", exc)
        print(f"rag export: {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        logger.error("rag export: cannot check %s: %s", req.output, exc)
        print(f"rag export: cannot check {req.output}: {exc}", file=sys.stderr)
        return 1
    try:
        markdown = asyncio.run(_export_with(reader_factory, req))
    except ExportError as exc:
        logger.error("rag export: %s", exc)
        print(f"rag export: {exc}", file=sys.stderr)
        return 1
    except DB_ERRORS as exc:
        logger.error("rag export: cannot read pgvector: %s", exc)
        print(f"rag export: cannot read pgvector ({exc}). "
              "Check it with: ./ccc_scripts/brewctl rag health", file=sys.stderr)
        return 1
    try:
        write_output(markdown, req.output)
    except OSError as exc:
        logger.error("rag export: cannot write %s: %s", req.output, exc)
        print(f"rag export: cannot write {req.output}: {exc}", file=sys.stderr)
        return 1
    return 0
