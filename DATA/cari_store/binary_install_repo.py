"""Repository for the deployed C++ binaries (``dist/bin`` or ``MATRIX_BIN_DIR``).

``stage(src, work)`` copies the build script into a scratch build directory;
``install(built)`` copies one freshly built binary into the bin directory,
keeping mode and mtime (the launcher compares mtimes to spot a stale build).
Installing a binary onto itself is a no-op.

Errors: a missing source → FileNotFoundError, filesystem failure → OSError.
Each is logged where it is raised.
"""
from __future__ import annotations

import logging
import shutil
from pathlib import Path

logger = logging.getLogger(__name__)


class BinaryInstallRepo:
    """Stage build inputs and install build outputs."""

    def __init__(self, bin_dir: Path) -> None:
        self.bin_dir = Path(bin_dir)

    @staticmethod
    def stage(src: Path, work: Path) -> Path:
        dest = Path(work) / Path(src).name
        try:
            Path(work).mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
        except OSError as exc:
            logger.error("cannot stage %s into %s: %s", src, work, exc)
            raise
        return dest

    def install(self, built: Path) -> Path:
        built = Path(built)
        dest = self.bin_dir / built.name
        if not built.is_file():
            logger.error("expected build output missing: %s", built)
            raise FileNotFoundError(built)
        try:
            self.bin_dir.mkdir(parents=True, exist_ok=True)
            if built.resolve() != dest.resolve():
                shutil.copy2(built, dest)
        except OSError as exc:
            logger.error("cannot install %s to %s: %s", built, dest, exc)
            raise
        return dest
