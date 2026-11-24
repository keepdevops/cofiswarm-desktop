"""Repository for ``sessions.json`` (written today by ``session_store.cpp``).

Format: a JSON object keyed by session id, each value
``{id, created_at, updated_at, runs: [...]}`` with epoch-millisecond stamps,
written exactly as nlohmann ``dump(2)``: 2-space indent, sorted keys, UTF-8,
no trailing newline.

Errors: missing record → KeyError, bad JSON or schema → ValueError,
filesystem failure → OSError. Each is logged where it is raised.
"""
from __future__ import annotations

import fcntl
import json
import logging
import os
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from pydantic import BaseModel, ConfigDict, ValidationError

logger = logging.getLogger(__name__)

FILENAME = "sessions.json"
# One flock per thread per path, so a read-modify-write can call save while it holds the lock.
_hold = threading.local()


class SessionRun(BaseModel):
    """One entry of ``runs``. Unknown fields pass through untouched."""
    model_config = ConfigDict(extra="allow")
    run_id: str | None = None
    mode: str | None = None
    prompt: str | None = None
    timestamp: int | None = None


class Session(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    created_at: int
    updated_at: int
    runs: list[SessionRun]


class SessionsRepo:
    """Load, query and persist the coordinator's sessions."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)

    @classmethod
    def in_project(cls, project_root: Path) -> "SessionsRepo":
        """``<project_root>/sessions.json``, where the coordinator keeps it."""
        return cls(Path(project_root) / FILENAME)

    # ── validation ────────────────────────────────────────────────────────
    def _validate(self, doc: Any) -> None:
        """Check shape only; the caller's dict is what gets written."""
        if not isinstance(doc, dict):
            logger.error("%s: sessions must be a JSON object", self.path)
            raise ValueError(f"{self.path}: sessions must be a JSON object")
        for sid, sess in doc.items():
            try:
                Session.model_validate(sess)
            except ValidationError as exc:
                logger.error("%s: session %s fails schema: %s", self.path, sid, exc)
                raise ValueError(f"{self.path}: session {sid} fails schema") from exc
            if sess["id"] != sid:
                logger.error("%s: key %s holds session id %s", self.path, sid, sess["id"])
                raise ValueError(f"{self.path}: key {sid} holds id {sess['id']}")

    # ── file I/O ──────────────────────────────────────────────────────────
    def load(self) -> dict[str, Any]:
        """All sessions. A missing file is an empty store, as in C++.

        Unlike ``session_load``, a corrupt file raises ValueError instead of
        silently becoming ``{}``, which the next save would then persist.
        """
        try:
            raw = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            logger.info("no sessions file at %s; starting empty", self.path)
            return {}
        except OSError as exc:
            logger.error("cannot read %s: %s", self.path, exc)
            raise
        try:
            doc = json.loads(raw)
        except json.JSONDecodeError as exc:
            logger.error("bad JSON in %s: %s", self.path, exc)
            raise ValueError(f"bad JSON in {self.path}") from exc
        self._validate(doc)
        return doc

    @contextmanager
    def exclusive(self) -> Iterator[None]:
        """Lock ``sessions.json.lock`` for a whole read-modify-write.

        Reentrant in the thread that holds it, so ``save`` can run inside.
        Another thread or process blocks until this releases.
        """
        key = os.fspath(self.path)
        if getattr(_hold, "depth", None) is None:
            _hold.depth = {}
            _hold.fd = {}
        depth = _hold.depth.get(key, 0)
        if depth == 0:
            try:
                self.path.parent.mkdir(parents=True, exist_ok=True)
                fd = os.open(key + ".lock", os.O_CREAT | os.O_RDWR, 0o644)
            except OSError as exc:
                logger.error("cannot open lock for %s: %s", self.path, exc)
                raise
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
            except OSError as exc:
                logger.error("cannot lock %s: %s", self.path, exc)
                os.close(fd)
                raise
            _hold.fd[key] = fd
        _hold.depth[key] = depth + 1
        try:
            yield
        finally:
            _hold.depth[key] -= 1
            if _hold.depth[key] == 0:
                fd = _hold.fd.pop(key)
                try:
                    fcntl.flock(fd, fcntl.LOCK_UN)
                except OSError as exc:
                    logger.error("cannot unlock %s: %s", self.path, exc)
                os.close(fd)

    def save(self, sessions: dict[str, Any]) -> None:
        """Validate, then replace the file atomically (temp, fsync, rename)."""
        self._validate(sessions)
        with self.exclusive():
            self._write(sessions)

    def _write(self, sessions: dict[str, Any]) -> None:
        text = json.dumps(sessions, indent=2, sort_keys=True, ensure_ascii=False)
        try:
            mode = self.path.stat().st_mode & 0o777
        except FileNotFoundError:
            mode = 0o644
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=f".{self.path.name}.")
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
                handle.write(text)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(tmp, mode)
            os.replace(tmp, self.path)
        except OSError as exc:
            logger.error("atomic write of %s failed: %s", self.path, exc)
            try:
                os.unlink(tmp)
            except OSError as cleanup:
                logger.error("cannot remove temp file %s: %s", tmp, cleanup)
            raise

    # ── queries and updates ───────────────────────────────────────────────
    def get(self, session_id: str) -> dict[str, Any]:
        """One session; raises KeyError if absent."""
        sessions = self.load()
        if session_id not in sessions:
            raise KeyError(f"session {session_id} not in {self.path}")
        return sessions[session_id]

    def delete(self, session_id: str) -> bool:
        """Remove a session; returns False if it was not there.

        The load and the save share one lock, so a second writer cannot
        replace the file between them and drop this removal — or keep a
        session this removal already deleted.
        """
        with self.exclusive():
            sessions = self.load()
            if session_id not in sessions:
                return False
            del sessions[session_id]
            self.save(sessions)
            return True
