"""Repository for ``swarm-config.json`` (deployed and active copies).

Format: ``{agents: [...], coordinator: {...}, rag: {...}, ui: {...}}`` written
exactly as nlohmann ``dump(2)`` (2-space indent, sorted keys, UTF-8, no
trailing newline), like the C++ writers in ``swarm_config_store*.{cpp,h}``.

Errors: missing file → FileNotFoundError, bad JSON or schema → ValueError,
filesystem failure → OSError. Each is logged where it is raised.
"""
from __future__ import annotations

import copy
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

FILENAME = "swarm-config.json"
# One flock per thread per path, so a read-modify-write can call save while it holds the lock.
_hold = threading.local()


class AgentEntry(BaseModel):
    """One ``agents`` element. Only ``name`` is required; the rest passes through."""
    model_config = ConfigDict(extra="allow")
    name: str


class SwarmConfigDoc(BaseModel):
    model_config = ConfigDict(extra="allow")
    agents: list[AgentEntry]
    coordinator: dict[str, Any] | None = None


class SwarmConfigRepo:
    """Read and write one swarm-config document."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)

    @classmethod
    def in_project(cls, project_root: Path) -> "SwarmConfigRepo":
        """``<project_root>/swarm-config.json``, the deployed (source) config."""
        return cls(Path(project_root) / FILENAME)

    @classmethod
    def from_env(cls, fallback_root: Path) -> "SwarmConfigRepo":
        """``$MATRIX_PROJECT_ROOT/swarm-config.json``, else ``fallback_root``'s."""
        root = os.environ.get("MATRIX_PROJECT_ROOT", "").strip()
        return cls.in_project(Path(root) if root else Path(fallback_root))

    def exists(self) -> bool:
        return self.path.is_file()

    # ── validation ────────────────────────────────────────────────────────
    def _validate(self, doc: Any) -> None:
        """Check shape only; the caller's dict is what gets written."""
        try:
            SwarmConfigDoc.model_validate(doc)
        except ValidationError as exc:
            logger.error("%s fails schema: %s", self.path, exc)
            raise ValueError(f"{self.path} fails swarm-config schema") from exc

    # ── file I/O ──────────────────────────────────────────────────────────
    def load_raw(self) -> str:
        """The file's exact text, schema-checked (to post to ``/api/configure``)."""
        try:
            raw = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            logger.error("no swarm config at %s", self.path)
            raise
        except OSError as exc:
            logger.error("cannot read %s: %s", self.path, exc)
            raise
        try:
            doc = json.loads(raw)
        except json.JSONDecodeError as exc:
            logger.error("bad JSON in %s: %s", self.path, exc)
            raise ValueError(f"bad JSON in {self.path}") from exc
        self._validate(doc)
        return raw

    def load(self) -> dict[str, Any]:
        """The whole document, schema-checked."""
        return json.loads(self.load_raw())

    @contextmanager
    def exclusive(self) -> Iterator[None]:
        """Lock ``swarm-config.json.lock`` for a whole read-modify-write.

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

    def save(self, doc: dict[str, Any]) -> None:
        """Validate, then replace the file atomically (temp, fsync, rename)."""
        self._validate(doc)
        with self.exclusive():
            self._write(doc)

    def _write(self, doc: dict[str, Any]) -> None:
        text = json.dumps(doc, indent=2, sort_keys=True, ensure_ascii=False)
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
    def agents(self) -> list[dict[str, Any]]:
        return self.load()["agents"]

    def agent(self, name: str) -> dict[str, Any] | None:
        """The agent row named ``name``, or None."""
        return next((row for row in self.agents() if row.get("name") == name), None)

    def upsert_agent(self, name: str, fields: dict[str, Any]) -> dict[str, Any]:
        """Merge ``fields`` into agent ``name``, or append ``{name, ...}``.

        Same rule as ``roster_io::upsert_agent_field``. Returns the row.
        The load and the save share one lock.
        """
        with self.exclusive():
            doc = copy.deepcopy(self.load())
            for row in doc["agents"]:
                if isinstance(row, dict) and row.get("name") == name:
                    row.update(fields)
                    break
            else:
                row = {"name": name, **fields}
                doc["agents"].append(row)
            self.save(doc)
        logger.info("upserted agent %s in %s", name, self.path)
        return row

    def replace_agents(self, agents: list[dict[str, Any]]) -> None:
        """Swap the whole ``agents`` array, keeping every other section."""
        with self.exclusive():
            doc = copy.deepcopy(self.load())
            doc["agents"] = agents
            self.save(doc)

    def set_modes_presets(self, modes: dict[str, Any],
                          presets: dict[str, Any] | None) -> None:
        """Write ``coordinator.modes`` and ``coordinator.presets``.

        Empty presets remove the key, as ``write_modes_presets_to_file`` does.
        The load and the save share one lock.
        """
        with self.exclusive():
            doc = copy.deepcopy(self.load())
            coord = doc.get("coordinator")
            if not isinstance(coord, dict):
                coord = {}
            coord["modes"] = modes
            if presets:
                coord["presets"] = presets
            else:
                coord.pop("presets", None)
            doc["coordinator"] = coord
            self.save(doc)
