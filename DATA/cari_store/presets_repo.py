"""Repository for ``presets/<name>.json`` (written today by ``coordinator_presets_dir.h``).

Format: one preset bundle per file, written exactly as nlohmann ``dump(2)``
followed by a newline. The file stem is the preset name. The directory sits
beside the source ``swarm-config.json``.

Errors: missing preset → FileNotFoundError, unsafe name, bad JSON or schema →
ValueError, filesystem failure → OSError. Each is logged where it is raised.
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError

logger = logging.getLogger(__name__)

DIRNAME = "presets"


class PresetBundle(BaseModel):
    """A saved coordinator preset. Unknown fields pass through untouched."""
    model_config = ConfigDict(extra="allow")
    mode: str | None = None
    agents: list[Any] | None = None


class PresetsRepo:
    """CRUD over the presets directory."""

    def __init__(self, directory: Path) -> None:
        self.dir = Path(directory)

    @classmethod
    def beside_config(cls, config_path: Path) -> "PresetsRepo":
        """``presets/`` next to the given swarm-config (``presets_dir::dir_for``)."""
        return cls(Path(config_path).parent / DIRNAME)

    # ── names and validation ──────────────────────────────────────────────
    def path_for(self, name: str) -> Path:
        """The same rule as ``presets_dir::safe_filename``: no separators, no traversal."""
        if not name or name in (".", "..") or any(c in name for c in "/\\\0"):
            logger.error("unsafe preset name rejected: %r", name)
            raise ValueError(f"unsafe preset name: {name!r}")
        return self.dir / f"{name}.json"

    def _validate(self, doc: Any, path: Path) -> None:
        try:
            PresetBundle.model_validate(doc)
        except ValidationError as exc:
            logger.error("%s fails preset schema: %s", path, exc)
            raise ValueError(f"{path} fails preset schema") from exc

    # ── reads ─────────────────────────────────────────────────────────────
    def names(self) -> list[str]:
        if not self.dir.is_dir():
            return []
        return sorted(p.stem for p in self.dir.glob("*.json") if p.is_file())

    def exists(self, name: str) -> bool:
        return self.path_for(name).is_file()

    def get(self, name: str) -> dict[str, Any]:
        """One bundle, schema-checked."""
        path = self.path_for(name)
        try:
            raw = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            logger.error("no preset at %s", path)
            raise
        except OSError as exc:
            logger.error("cannot read %s: %s", path, exc)
            raise
        try:
            doc = json.loads(raw)
        except json.JSONDecodeError as exc:
            logger.error("bad JSON in %s: %s", path, exc)
            raise ValueError(f"bad JSON in {path}") from exc
        self._validate(doc, path)
        return doc

    def load_all(self) -> dict[str, dict[str, Any]]:
        """Every readable preset, keyed by name.

        As in ``presets_dir::load_into``, a bad file is logged and skipped so
        one broken preset cannot hide the rest.
        """
        out: dict[str, dict[str, Any]] = {}
        for name in self.names():
            try:
                out[name] = self.get(name)
            except (OSError, ValueError) as exc:
                logger.error("skipping preset %s: %s", name, exc)
        return out

    # ── writes ────────────────────────────────────────────────────────────
    def put(self, name: str, bundle: dict[str, Any]) -> Path:
        """Validate and write ``presets/<name>.json`` atomically (temp, fsync, rename)."""
        path = self.path_for(name)
        self._validate(bundle, path)
        text = json.dumps(bundle, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
        try:
            mode = path.stat().st_mode & 0o777
        except FileNotFoundError:
            mode = 0o644
        self.dir.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.dir, prefix=f".{path.name}.")
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
                handle.write(text)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(tmp, mode)
            os.replace(tmp, path)
        except OSError as exc:
            logger.error("atomic write of %s failed: %s", path, exc)
            try:
                os.unlink(tmp)
            except OSError as cleanup:
                logger.error("cannot remove temp file %s: %s", tmp, cleanup)
            raise
        logger.info("wrote preset %s", path)
        return path

    def delete(self, name: str) -> bool:
        """Remove a preset. A missing file is success (returns False)."""
        path = self.path_for(name)
        try:
            path.unlink()
        except FileNotFoundError:
            return False
        except OSError as exc:
            logger.error("cannot remove %s: %s", path, exc)
            raise
        return True
