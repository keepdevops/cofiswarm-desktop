"""llama-server binary location.

Must match ccc_scripts/llama-bin.sh and matrix_env.cpp
platform_default_llama_server. MATRIX_LLAMA_SERVER wins when it is set.
"""
from __future__ import annotations

import json
import logging
import os
import platform
import shutil

logger = logging.getLogger(__name__)


def platform_default_llama_server() -> str:
    """Per-OS binary used when MATRIX_LLAMA_SERVER is unset."""
    if platform.system() == "Darwin":
        # The short /Users/Shared/llama/llama-server build has a dangling
        # @rpath and will not load. The cpp-master build ships its dylibs.
        return "/Users/Shared/llama/llama.cpp-master/build/bin/llama-server"
    prefix = os.environ.get("MATRIX_PREFIX", "").strip() or "/opt/matrix"
    return os.path.join(prefix, "llama.cpp", "build", "bin", "llama-server")


def llama_server_path() -> str | None:
    """Executable llama-server, or None when nothing on disk or PATH qualifies."""
    env_path = os.environ.get("MATRIX_LLAMA_SERVER", "").strip()
    if env_path:
        if os.path.isfile(env_path) and os.access(env_path, os.X_OK):
            return env_path
        logger.warning("MATRIX_LLAMA_SERVER=%s is not an executable file", env_path)

    candidate = platform_default_llama_server()
    if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
        return candidate
    return shutil.which("llama-server")


def vllm_ports_from_config() -> list[int]:
    """Ports of vLLM agents in the active swarm config. No fixed port scan."""
    root = os.environ.get("MATRIX_PROJECT_ROOT", "").strip()
    path = os.path.join(root, "swarm-config.json") if root else ""
    if not path or not os.path.isfile(path):
        logger.warning("no swarm-config.json under MATRIX_PROJECT_ROOT; not probing vLLM")
        return []
    try:
        with open(path, encoding="utf-8") as handle:
            agents = json.load(handle).get("agents") or []
    except (OSError, json.JSONDecodeError) as exc:
        logger.error("cannot read %s for vLLM ports: %s", path, exc)
        return []
    ports: list[int] = []
    for agent in agents:
        if not isinstance(agent, dict):
            continue
        kind = str(agent.get("engine") or agent.get("backend") or "").lower()
        port = agent.get("port")
        if kind not in {"vllm", "docker-vllm"}:
            continue
        if isinstance(port, int) and 0 < port < 65536:
            ports.append(port)
        else:
            logger.error("vLLM agent %s has no integer port", agent.get("name", "?"))
    return ports
