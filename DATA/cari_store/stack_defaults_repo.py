"""Repository for ``DATA/config/stack-defaults.json``: the one table of ports,
install prefix, model dirs and process-ownership patterns.

``load()`` reads and schema-checks the table and returns the dict; it is the
only place the file is opened. Compute (``orchestration.stack_defaults``)
receives an instance and keeps only the typed accessors.

Errors: missing file → FileNotFoundError, bad JSON or a table the readers
cannot apply → ValueError. Each is logged where it is raised.
"""
from __future__ import annotations

import json
import logging
from pathlib import Path

logger = logging.getLogger(__name__)

FILENAME = "stack-defaults.json"

# Every port the table may name, with its C++ constant (stack_defaults_gen.h).
# Part of the schema: an unknown port name is a table the readers cannot apply.
_CPP_CONST = {
    "MATRIX_UI_PORT": "kUi",
    "MATRIX_PROXY_PORT": "kProxy",
    "ORCH_SIDECAR_PORT": "kOrchestrate",
    "MATRIX_COORDINATOR_PORT": "kCoordinator",
    "RAG_INGEST_PORT": "kRag",
    "RAG_EMBED_PORT": "kRagEmbed",
}


class StackDefaultsRepo:
    """Read one stack-defaults table."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)

    @classmethod
    def locate(cls) -> "StackDefaultsRepo":
        """The repo checkout's DATA/config/, or the staged dist/python/config copy."""
        here = Path(__file__).resolve()
        candidates = (
            here.parents[2] / "DATA/config" / FILENAME,   # <repo>/DATA/cari_store/
            here.parents[1] / "config" / FILENAME,       # dist/python/cari_store/
        )
        for path in candidates:
            if path.is_file():
                return cls(path)
        logger.error("%s not found at %s", FILENAME, " or ".join(str(p) for p in candidates))
        raise FileNotFoundError(f"{FILENAME} not found at " + " or ".join(str(p) for p in candidates))

    def load(self) -> dict:
        """The validated table."""
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            logger.error("cannot read %s: not found", self.path)
            raise
        except OSError as exc:
            logger.error("cannot read %s: %s", self.path, exc)
            raise
        except json.JSONDecodeError as exc:
            logger.error("bad JSON in %s: %s", self.path, exc)
            raise ValueError(f"bad JSON in {self.path}") from exc
        try:
            validate(data)
        except ValueError as exc:
            logger.error("%s: %s", self.path, exc)
            raise
        return data


def _require(data: dict, key: str):
    if key not in data:
        raise ValueError(f"stack-defaults.json missing {key}")
    return data[key]


def _port(value, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 0 < value < 65536:
        raise ValueError(f"stack-defaults.json {label}={value!r} is not a port")
    return value


def validate(data: dict) -> None:
    """Reject a table the readers cannot apply. Raises ValueError."""
    ports = _require(data, "ports")
    if not isinstance(ports, list) or not ports:
        raise ValueError("stack-defaults.json ports must be a non-empty list")
    seen: set[str] = set()
    for entry in ports:
        if not isinstance(entry, dict):
            raise ValueError("stack-defaults.json port entry is not an object")
        name = entry.get("name")
        if not isinstance(name, str) or not name or name in seen:
            raise ValueError(f"stack-defaults.json bad port name {name!r}")
        if name not in _CPP_CONST:
            raise ValueError(f"stack-defaults.json port {name} has no C++ constant")
        seen.add(name)
        _port(entry.get("default"), name)
        label = entry.get("label")
        if not isinstance(label, str) or not label:
            raise ValueError(f"stack-defaults.json {name} needs a label")
        aliases = entry.get("aliases") or []
        if not isinstance(aliases, list) or any(not isinstance(a, str) or not a for a in aliases):
            raise ValueError(f"stack-defaults.json {name} aliases must be strings")
        if len(aliases) > 1:
            raise ValueError(f"stack-defaults.json {name} has more than one alias")
    dyn = _require(data, "dynamicPorts")
    if not isinstance(dyn, dict):
        raise ValueError("stack-defaults.json dynamicPorts must be {first, last}")
    first = _port(dyn.get("first"), "dynamicPorts.first")
    last = _port(dyn.get("last"), "dynamicPorts.last")
    # The proxy auto-assigns engine ports from this range, skipping named ports.
    named = {e["default"] for e in ports}
    if last < first or len(set(range(first, last + 1)) - named) == 0:
        raise ValueError(f"stack-defaults.json dynamicPorts {first}-{last} leaves no engine port")
    prefix = _require(data, "prefix")
    llama = _require(data, "llamaServer")
    model = _require(data, "modelDir")
    slots = _require(data, "slotsDir")
    mlx = _require(data, "mlxPrefix")
    # One layout on every OS: no per-platform keys, so macOS and Linux cannot drift.
    if not isinstance(prefix, str) or not prefix.startswith("/"):
        raise ValueError("stack-defaults.json prefix must be an absolute path")
    suffix = llama.get("suffix")
    if not isinstance(suffix, str) or not suffix.startswith("/"):
        raise ValueError("stack-defaults.json llamaServer.suffix must start with /")
    if not isinstance(model.get("default"), str) or not model["default"].startswith("/"):
        raise ValueError("stack-defaults.json modelDir.default must be absolute")
    legacy = model.get("legacy")
    if not isinstance(legacy, list) or any(
            not isinstance(p, str) or not p.startswith("/") or p.endswith("/") for p in legacy):
        raise ValueError("stack-defaults.json modelDir.legacy must be absolute paths without a trailing /")
    rel = slots.get("homeRelative")
    if not isinstance(rel, str) or not rel or rel.startswith("/"):
        raise ValueError("stack-defaults.json slotsDir.homeRelative must be relative")
    if not isinstance(slots.get("fallback"), str) or not slots["fallback"].startswith("/"):
        raise ValueError("stack-defaults.json slotsDir.fallback must be absolute")
    mlx_rel = mlx.get("homeRelative")
    if not isinstance(mlx_rel, str) or not mlx_rel or mlx_rel.startswith("/"):
        raise ValueError("stack-defaults.json mlxPrefix.homeRelative must be relative")
    roots = _require(data, "mlxSearchRoots")
    names = _require(data, "mlxEnvNames")
    if not isinstance(roots, list) or not roots or any(not isinstance(r, str) or not r for r in roots):
        raise ValueError("stack-defaults.json mlxSearchRoots must be a list of paths")
    if not isinstance(names, list) or not names or any(not isinstance(n, str) or not n for n in names):
        raise ValueError("stack-defaults.json mlxEnvNames must be a list of names")
    for key in ("vllmEnvName", "activeConfig", "ownedLlama", "ownedMarker", "ownedEmbed"):
        if not isinstance(_require(data, key), str) or not data[key]:
            raise ValueError(f"stack-defaults.json {key} must be a string")
    if any("{slots}" not in data[k] for k in ("ownedLlama", "ownedMarker", "ownedEmbed")):
        raise ValueError("stack-defaults.json ownership patterns must contain {slots}")
    for text in (data["ownedLlama"], data["ownedMarker"], data["ownedEmbed"], data["activeConfig"]):
        if "\n" in text or "\r" in text:
            raise ValueError("stack-defaults.json string contains a newline")
