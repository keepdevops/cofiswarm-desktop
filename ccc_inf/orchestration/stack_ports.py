"""Desktop stack ports.

The numbers match cpp_core/src/stack_ports.h, ccc_scripts/stack-ports.sh,
and ccc_scripts/bin/stack-ports.mjs. Call sites use stack_port(); they do
not repeat the number.
"""
from __future__ import annotations

import logging
import os
from typing import Mapping

logger = logging.getLogger(__name__)

# Order is the order stack_ports() reports. Do not sort.
PORT_ENV: tuple[tuple[str, int], ...] = (
    ("MATRIX_UI_PORT", 3000),
    ("MATRIX_PROXY_PORT", 3002),
    ("ORCH_SIDECAR_PORT", 3003),
    ("MATRIX_COORDINATOR_PORT", 8000),
    ("RAG_INGEST_PORT", 8001),
    ("FILES_SIDECAR_PORT", 8002),
)
PORT_DEFAULTS = dict(PORT_ENV)


def env_port(name: str, default: int, env: Mapping[str, str] | None = None) -> int:
    """Port from env, or the default. A malformed value is logged, not guessed."""
    raw = (os.environ if env is None else env).get(name, "").strip()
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
    """Resolve a known stack port. Unknown names are an error, not a guess."""
    if name not in PORT_DEFAULTS:
        logger.error("unknown stack port %s", name)
        raise KeyError(name)
    return env_port(name, PORT_DEFAULTS[name], env)


def rag_base(env: Mapping[str, str] | None = None) -> str:
    """Host:port of the RAG ingest sidecar. RAG_INGEST_HOST may include a scheme."""
    src = os.environ if env is None else env
    host = src.get("RAG_INGEST_HOST", "http://127.0.0.1")
    return f"{host}:{stack_port('RAG_INGEST_PORT', env)}"
