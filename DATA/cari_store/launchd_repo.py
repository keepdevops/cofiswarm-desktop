"""Repository for one launchd job plist under ``~/Library/LaunchAgents``.

``write(text)`` replaces the plist atomically (temp file, fsync, rename), so an
interrupted ``brewctl down`` never leaves launchd a truncated job. The plist
text itself is the caller's: compute decides what the job should say.

Errors: filesystem failure → OSError, logged where it is raised.
"""
from __future__ import annotations

import logging
import os
import tempfile
from pathlib import Path

logger = logging.getLogger(__name__)


class LaunchdRepo:
    """Write one launchd plist."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)

    @classmethod
    def user_agent(cls, label: str) -> "LaunchdRepo":
        if not label or "/" in label or label.startswith("."):
            logger.error("invalid launchd label %r", label)
            raise ValueError(f"invalid launchd label {label!r}")
        return cls(Path.home() / "Library" / "LaunchAgents" / f"{label}.plist")

    def write(self, text: str) -> None:
        if not text.lstrip().startswith("<?xml"):
            logger.error("refusing to write %s: not a plist document", self.path)
            raise ValueError("plist text must start with an XML declaration")
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=f".{self.path.name}.")
        except OSError as exc:
            logger.error("cannot write %s: %s", self.path, exc)
            raise
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(text)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(tmp, 0o644)
            os.replace(tmp, self.path)
        except OSError as exc:
            logger.error("cannot write %s: %s", self.path, exc)
            try:
                os.unlink(tmp)
            except OSError as cleanup:
                logger.error("cannot remove temp file %s: %s", tmp, cleanup)
            raise
