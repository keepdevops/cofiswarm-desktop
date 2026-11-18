"""Repository for the launcher's pidfile, ``logs/matrix.pids``.

Format (unchanged): one decimal pid per line. Lines that are not a pid
(blank, comments, junk) are ignored on read, as they always were.

Errors: filesystem failure → OSError, logged where it is raised. A missing
file reads as no pids.
"""
from __future__ import annotations

import logging
import os
import tempfile
from pathlib import Path

logger = logging.getLogger(__name__)

FILENAME = "matrix.pids"


class PidfileRepo:
    """Read, reset and append to one pidfile."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)

    @classmethod
    def in_logs(cls, logs_dir: Path) -> "PidfileRepo":
        return cls(Path(logs_dir) / FILENAME)

    def pids(self) -> list[int]:
        """Every pid recorded, in file order. Missing file → []."""
        try:
            text = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return []
        except OSError as exc:
            logger.error("cannot read %s: %s", self.path, exc)
            raise
        return [int(line.strip()) for line in text.splitlines() if line.strip().isdigit()]

    def reset(self) -> None:
        """Empty the file atomically (creating it and its directory if needed)."""
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=f".{self.path.name}.")
        except OSError as exc:
            logger.error("cannot reset %s: %s", self.path, exc)
            raise
        try:
            os.close(fd)
            os.replace(tmp, self.path)
        except OSError as exc:
            logger.error("cannot reset %s: %s", self.path, exc)
            try:
                os.unlink(tmp)
            except OSError as cleanup:
                logger.error("cannot remove temp file %s: %s", tmp, cleanup)
            raise

    def append(self, pid: int) -> None:
        """Record one pid on its own line."""
        if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
            logger.error("refusing to record %r in %s: not a pid", pid, self.path)
            raise ValueError(f"not a pid: {pid!r}")
        try:
            with open(self.path, "a", encoding="utf-8") as handle:
                handle.write(f"{pid}\n")
        except OSError as exc:
            logger.error("cannot append to %s: %s", self.path, exc)
            raise
