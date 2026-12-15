"""DATA/config/mac-starters.json: which agents a Mac starter setup places where."""
from __future__ import annotations

import logging
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field, ValidationError

log = logging.getLogger(__name__)


class Placement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    engine: str
    backend: str | None = None
    model: str
    port: int = Field(ge=1024, le=65535)
    server_group: str
    context: int = Field(gt=0)
    ctx_cap: int = Field(gt=0)
    parallel: int | None = Field(default=None, gt=0)
    gpu_layers: int | None = None
    flash_attn: bool | None = None
    read_timeout_secs: int = Field(gt=0)


class Group(BaseModel):
    model_config = ConfigDict(extra="forbid")
    agents: list[str] = Field(min_length=1)
    placement: Placement


class Setup(BaseModel):
    model_config = ConfigDict(extra="forbid")
    groups: list[Group] = Field(min_length=1)


class Starters(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    doc: str = Field(default="", alias="_doc")
    setups: dict[str, Setup]


class MacStartersRepo:
    def __init__(self, path: Path) -> None:
        self.path = path

    @classmethod
    def in_project(cls, root: Path) -> "MacStartersRepo":
        return cls(root / "DATA" / "config" / "mac-starters.json")

    def load(self) -> dict[str, Setup]:
        try:
            return Starters.model_validate_json(self.path.read_text(encoding="utf-8")).setups
        except (OSError, ValidationError) as exc:
            log.error("cannot load %s: %s", self.path, exc)
            raise
