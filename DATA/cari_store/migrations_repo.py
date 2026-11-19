"""Repository for the pgvector store's SQL migrations (``NNN_*.sql``).

``migrations()`` returns ``(name, sql)`` pairs in filename order, so 001 runs
before 002. ``shipped()`` names the shipped directory, ``migrations/rag/``
beside this package (DATA/ in a checkout, dist/python/ shipped); a test can
point at its own.

Errors: missing directory → FileNotFoundError, unreadable file → OSError.
Each is logged where it is raised.
"""
from __future__ import annotations

import logging
from pathlib import Path

logger = logging.getLogger(__name__)


class MigrationsRepo:
    """Read one directory of SQL migrations."""

    RELATIVE = Path("migrations") / "rag"

    def __init__(self, directory: Path) -> None:
        self.directory = Path(directory)

    @classmethod
    def shipped(cls) -> "MigrationsRepo":
        """The pgvector migrations that ship with this package."""
        return cls(Path(__file__).resolve().parent.parent / cls.RELATIVE)

    def paths(self) -> list[Path]:
        if not self.directory.is_dir():
            logger.error("rag-migrate: migrations dir missing: %s", self.directory)
            raise FileNotFoundError(self.directory)
        return sorted(self.directory.glob("*.sql"))

    def migrations(self) -> list[tuple[str, str]]:
        out: list[tuple[str, str]] = []
        for path in self.paths():
            try:
                out.append((path.name, path.read_text(encoding="utf-8")))
            except OSError as exc:
                logger.error("rag-migrate: cannot read %s: %s", path.name, exc)
                raise
        return out
