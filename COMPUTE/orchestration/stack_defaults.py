"""Load DATA/config/stack-defaults.json.

Python and the Node launcher read this file directly. The C++ header and the
shell snippet are generated from it by ccc_scripts/gen_stack_defaults.py.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path

from cari_store.stack_defaults_repo import _CPP_CONST, StackDefaultsRepo

logger = logging.getLogger(__name__)


_TABLE: dict | None = None


_REPO: StackDefaultsRepo | None = None


def use_repo(repo: StackDefaultsRepo | None) -> None:
    """Inject the table's repository (tests, a relocated install). None resets
    to the default location. Clears the cached table either way."""
    global _REPO, _TABLE
    _REPO, _TABLE = repo, None


def table_path() -> Path:
    """Where the table is read from."""
    return (_REPO or StackDefaultsRepo.locate()).path


def table() -> dict:
    """The validated table, read once through the injected repository."""
    global _TABLE, _REPO
    if _TABLE is None:
        if _REPO is None:
            _REPO = StackDefaultsRepo.locate()
        _TABLE = _REPO.load()  # logs and raises on a missing or invalid table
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


def dynamic_port_range() -> tuple[int, int]:
    """(first, last) engine ports the proxy auto-assigns; named ports are skipped."""
    dyn = table()["dynamicPorts"]
    return dyn["first"], dyn["last"]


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


def owned_embed() -> str:
    """The RAG embedding server's marker; the proxy's sweeps never match it."""
    return table()["ownedEmbed"]


def cpp_const(name: str) -> str:
    return _CPP_CONST[name]
