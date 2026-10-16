"""Load ccc_config/stack-defaults.json.

Python and the Node launcher read this file directly. The C++ header and the
shell snippet are generated from it by ccc_scripts/gen_stack_defaults.py.
"""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path

logger = logging.getLogger(__name__)

_CPP_CONST = {
    "MATRIX_UI_PORT": "kUi",
    "MATRIX_PROXY_PORT": "kProxy",
    "ORCH_SIDECAR_PORT": "kOrchestrate",
    "MATRIX_COORDINATOR_PORT": "kCoordinator",
    "RAG_INGEST_PORT": "kRag",
    "FILES_SIDECAR_PORT": "kFiles",
}

_TABLE: dict | None = None


def table_path() -> Path:
    """Repo checkout, or the staged dist/python/config copy."""
    here = Path(__file__).resolve()
    candidates = (
        here.parents[2] / "ccc_config" / "stack-defaults.json",
        here.parents[1] / "config" / "stack-defaults.json",
    )
    for path in candidates:
        if path.is_file():
            return path
    raise FileNotFoundError(
        "stack-defaults.json not found at "
        + " or ".join(str(p) for p in candidates)
    )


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
    _port(_require(data, "dynamicPortBase"), "dynamicPortBase")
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
    for key in ("vllmEnvName", "activeConfig", "ownedLlama", "ownedMarker"):
        if not isinstance(_require(data, key), str) or not data[key]:
            raise ValueError(f"stack-defaults.json {key} must be a string")
    if "{slots}" not in data["ownedLlama"] or "{slots}" not in data["ownedMarker"]:
        raise ValueError("stack-defaults.json ownership patterns must contain {slots}")
    for text in (data["ownedLlama"], data["ownedMarker"], data["activeConfig"]):
        if "\n" in text or "\r" in text:
            raise ValueError("stack-defaults.json string contains a newline")


def table() -> dict:
    global _TABLE
    if _TABLE is None:
        path = table_path()
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            logger.error("cannot read %s: %s", path, exc)
            raise
        try:
            validate(data)
        except ValueError as exc:
            logger.error("%s", exc)
            raise
        _TABLE = data
    return _TABLE


def port_entries() -> list[dict]:
    return list(table()["ports"])


def port_defaults() -> dict[str, int]:
    return {entry["name"]: entry["default"] for entry in port_entries()}


def aliases_for(name: str) -> tuple[str, ...]:
    for entry in port_entries():
        if entry["name"] == name:
            return tuple(entry.get("aliases") or ())
    return ()


def dynamic_port_base() -> int:
    return table()["dynamicPortBase"]


def llama_server() -> str:
    """llama-server path, the same on every OS. MATRIX_PREFIX replaces the prefix."""
    data = table()
    prefix = os.environ.get("MATRIX_PREFIX", "").strip() or data["prefix"]
    return prefix + data["llamaServer"]["suffix"]


def model_dir() -> str:
    return table()["modelDir"]["default"]


def legacy_model_dirs() -> list[str]:
    """Older default roots that configs may still name; rewritten to the host's."""
    return list(table()["modelDir"]["legacy"])


def slots_dir() -> str:
    home = os.environ.get("HOME", "").strip()
    spec = table()["slotsDir"]
    if home:
        return os.path.join(home, spec["homeRelative"])
    return spec["fallback"]


def mlx_prefix() -> str:
    home = os.environ.get("HOME", "").strip()
    if not home:
        logger.error("mlx prefix: HOME is empty")
        return ""
    return os.path.join(home, table()["mlxPrefix"]["homeRelative"])


def expand_root(root: str, home: str) -> str:
    if root.startswith("~/"):
        if not home:
            raise ValueError(f"{root} needs HOME")
        return home + root[1:]
    return root


def mlx_search_roots(home: str | None = None) -> list[str]:
    home = os.environ.get("HOME", "").strip() if home is None else home
    return [expand_root(root, home) for root in table()["mlxSearchRoots"]]


def mlx_env_names() -> list[str]:
    return list(table()["mlxEnvNames"])


def vllm_env_name() -> str:
    return table()["vllmEnvName"]


def active_config() -> str:
    return table()["activeConfig"]


def owned_llama() -> str:
    return table()["ownedLlama"]


def owned_marker() -> str:
    return table()["ownedMarker"]


def cpp_const(name: str) -> str:
    return _CPP_CONST[name]
