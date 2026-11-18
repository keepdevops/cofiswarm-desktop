"""Desktop stack ports.

Numbers come from DATA/config/stack-defaults.json. Call sites use stack_port();
they do not repeat the number.
"""
from __future__ import annotations

import logging
import os
from typing import Mapping

from .stack_defaults import aliases_for, port_defaults, port_entries

logger = logging.getLogger(__name__)

# Order is the order stack_ports() reports. Do not sort.
PORT_ENV: tuple[tuple[str, int], ...] = tuple(
    (entry["name"], entry["default"]) for entry in port_entries()
)
PORT_DEFAULTS = port_defaults()


def env_port(name: str, default: int, env: Mapping[str, str] | None = None) -> int:
    """Port from env, or the default. A malformed value is logged, not guessed."""
    raw = (os.environ if env is None else env).get(name, "")
    raw = raw.strip() if isinstance(raw, str) else ""
    if not raw:
        return default
    try:
        port = int(raw)
    except ValueError:
        logger.error("%s=%r is not a port number; using %d", name, raw, default)
        return default
    if not 0 < port < 65536:
        logger.error("%s=%d is out of range; using %d", name, port, default)
        return default
    return port


def stack_port(name: str, env: Mapping[str, str] | None = None) -> int:
    """Resolve a known stack port. Unknown names are an error, not a guess.

    The primary env var wins. When it is unset, each alias is tried in order
    (ORCH_SIDECAR_PORT falls back to MLX_COORD_PORT).
    """
    if name not in PORT_DEFAULTS:
        logger.error("unknown stack port %s", name)
        raise KeyError(name)
    src = os.environ if env is None else env
    chosen = name
    primary = src.get(name, "")
    if not (primary.strip() if isinstance(primary, str) else primary):
        for alias in aliases_for(name):
            raw = src.get(alias, "")
            if (raw.strip() if isinstance(raw, str) else raw):
                chosen = alias
                break
    return env_port(chosen, PORT_DEFAULTS[name], src)


def rag_base(env: Mapping[str, str] | None = None) -> str:
    """Host:port of the RAG ingest sidecar. RAG_INGEST_HOST may include a scheme."""
    src = os.environ if env is None else env
    host = src.get("RAG_INGEST_HOST", "http://127.0.0.1")
    return f"{host}:{stack_port('RAG_INGEST_PORT', env)}"
