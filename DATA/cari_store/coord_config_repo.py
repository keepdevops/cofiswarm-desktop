"""Repository for ``DATA/config/coordinator.json`` (coordinator, ui and rag sections).

Read only. ``load()`` returns the schema-checked document; ``rag_embedder()``
returns ``rag.embedder`` as stored (or None), and the caller decides whether
that value is usable.

Errors: missing file → FileNotFoundError, bad JSON or schema → ValueError,
filesystem failure → OSError. Each is logged where it is raised.
"""
from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError

logger = logging.getLogger(__name__)

RELATIVE = Path("DATA/config") / "coordinator.json"


class CoordConfigDoc(BaseModel):
    """Top level of coordinator.json. Sections are optional; unknown keys pass."""
    model_config = ConfigDict(extra="allow")
    coordinator: dict[str, Any] | None = None
    ui: dict[str, Any] | None = None
    rag: dict[str, Any] | None = None


class CoordConfigRepo:
    """Read one coordinator.json."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)

    @classmethod
    def in_project(cls, project_root: Path) -> "CoordConfigRepo":
        return cls(Path(project_root) / RELATIVE)

    def load(self) -> dict[str, Any]:
        try:
            raw = self.path.read_text(encoding="utf-8")
        except OSError as exc:
            logger.error("cannot read %s: %s", self.path, exc)
            raise
        try:
            doc = json.loads(raw)
        except json.JSONDecodeError as exc:
            logger.error("bad JSON in %s: %s", self.path, exc)
            raise ValueError(f"bad JSON in {self.path}") from exc
        try:
            CoordConfigDoc.model_validate(doc)
        except ValidationError as exc:
            logger.error("%s fails the coordinator.json schema: %s", self.path, exc)
            raise ValueError(f"{self.path} fails the coordinator.json schema") from exc
        return doc

    def rag_embedder(self) -> Any:
        """``rag.embedder`` as stored, or None when unset."""
        return (self.load().get("rag") or {}).get("embedder")
