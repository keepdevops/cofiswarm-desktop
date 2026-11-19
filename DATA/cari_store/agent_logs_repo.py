"""Repository for ``agent_logs/``.

Files kept as they are today:
- ``<port>.log``: raw engine stdout/stderr, appended by the proxy's spawn code.
- ``<name>.log``: service logs such as ``coordinator.log``.
- ``<name>.jsonl``: JSON-lines logs (accepted; the C++ repo mirrors it).
This repository resolves those paths, opens them for appending and tails them.
It never rewrites a log.

Errors: missing log → FileNotFoundError, unsafe name or port → ValueError,
filesystem failure → OSError. Each is logged where it is raised.
"""
from __future__ import annotations

import logging
import re
from pathlib import Path
from typing import BinaryIO

logger = logging.getLogger(__name__)

DIRNAME = "agent_logs"
LAUNCHER_DIRNAME = "logs"  # launcher/brewctl logs and pidfiles
_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
_SUFFIXES = (".log", ".jsonl")


class AgentLogsRepo:
    """Paths, appends and tails for one ``agent_logs`` directory."""

    def __init__(self, directory: Path) -> None:
        self.dir = Path(directory)

    @classmethod
    def in_project(cls, project_root: Path) -> "AgentLogsRepo":
        return cls(Path(project_root) / DIRNAME)

    @classmethod
    def launcher_in_project(cls, project_root: Path) -> "AgentLogsRepo":
        """The launcher's log directory (``logs/``), beside ``agent_logs/``."""
        return cls(Path(project_root) / LAUNCHER_DIRNAME)

    def path_for(self, name: str, suffix: str = ".log") -> Path:
        """``agent_logs/<name><suffix>``; ``suffix`` is ``.log`` or ``.jsonl``."""
        if suffix not in _SUFFIXES:
            logger.error("unsupported log suffix %r", suffix)
            raise ValueError(f"unsupported log suffix: {suffix!r}")
        if not _NAME.match(name or "") or ".." in name:
            logger.error("unsafe log name rejected: %r", name)
            raise ValueError(f"unsafe log name: {name!r}")
        return self.dir / f"{name}{suffix}"

    def path_for_port(self, port: int) -> Path:
        """The engine log the proxy writes for ``port``."""
        if isinstance(port, bool) or not isinstance(port, int) or not 0 < port < 65536:
            logger.error("not a port: %r", port)
            raise ValueError(f"not a port: {port!r}")
        return self.path_for(str(port))

    def ensure_dir(self) -> Path:
        try:
            self.dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            logger.error("cannot create %s: %s", self.dir, exc)
            raise
        return self.dir

    def open_append(self, name: str, suffix: str = ".log") -> BinaryIO:
        """A binary append handle, ready to hand to ``subprocess.Popen``."""
        path = self.path_for(name, suffix)
        self.ensure_dir()
        try:
            return open(path, "ab")
        except OSError as exc:
            logger.error("cannot open %s for append: %s", path, exc)
            raise

    def tail(self, name: str, n: int = 100, suffix: str = ".log") -> list[str]:
        """The last ``n`` non-empty lines, like ``proxy_tail_log_lines``.

        A missing file raises FileNotFoundError. The C++ version returns a
        placeholder line instead; formatting that is the caller's job.
        """
        if n < 0:
            logger.error("tail of %s asked for %d lines", name, n)
            raise ValueError(f"n must be >= 0, got {n}")
        path = self.path_for(name, suffix)
        try:
            with open(path, encoding="utf-8", errors="replace") as handle:
                lines = [ln.rstrip("\r\n") for ln in handle]
        except FileNotFoundError:
            logger.info("no log at %s", path)
            raise
        except OSError as exc:
            logger.error("cannot read %s: %s", path, exc)
            raise
        lines = [ln for ln in lines if ln]
        return lines[-n:] if n else []

    def names(self) -> list[str]:
        """Every log file name in the directory (with suffix), sorted."""
        if not self.dir.is_dir():
            return []
        return sorted(p.name for p in self.dir.iterdir()
                      if p.is_file() and p.suffix in _SUFFIXES)
