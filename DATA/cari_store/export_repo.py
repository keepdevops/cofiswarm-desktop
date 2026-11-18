"""Repository for ``brewctl rag export`` output files (session notes as Markdown).

``check(path, force)`` refuses up front to clobber a file that may hold the
user's edits; ``write(path, text)`` replaces it atomically, keeping an existing
file's mode (a new file gets 0666 & ~umask), so a failed ``--force`` write
never leaves a truncated copy.

Errors: an unusable target → ExportTargetError (a ValueError), filesystem
failure → OSError. Each is logged where it is raised.
"""
from __future__ import annotations

import logging
import os
import stat
import tempfile
from pathlib import Path

logger = logging.getLogger(__name__)


class ExportTargetError(ValueError):
    """The output path is a directory, or an existing file without --force."""


class ExportRepo:
    """Check and write export files."""

    def check(self, path: Path, force: bool) -> None:
        path = Path(path).expanduser()
        if path.is_dir():
            logger.error("rag export: %s is a directory", path)
            raise ExportTargetError(f"{path} is a directory; give a file path")
        if path.exists() and not force:
            logger.error("rag export: %s exists and --force was not given", path)
            raise ExportTargetError(f"{path} already exists; it may hold your edits. "
                                    "Re-run with --force to replace it.")

    def write(self, path: Path, text: str) -> Path:
        """Write `text` (UTF-8) to `path`; returns the expanded path written."""
        path = Path(path).expanduser()
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            mode = self._target_mode(path)
            tmp = tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.",
                                              suffix=".tmp", delete=False)
        except OSError as exc:
            logger.error("rag export: cannot prepare %s: %s", path, exc)
            raise
        try:
            os.chmod(tmp.name, mode)
            with tmp:
                tmp.write(text.encode("utf-8"))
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
        return path

    @staticmethod
    def _target_mode(path: Path) -> int:
        if path.exists():
            return stat.S_IMODE(path.stat().st_mode)
        umask = os.umask(0)
        os.umask(umask)
        return 0o666 & ~umask
