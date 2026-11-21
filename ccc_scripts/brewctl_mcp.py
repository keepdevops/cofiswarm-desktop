"""`brewctl mcp [--allow-write]`: start the optional MCP plugin on stdio.

The plugin (COMPUTE/plugins/cofiswarm_mcp) is not a core package and does not
import `orchestration`. This is the one place the two meet: it resolves the
proxy port the way every launcher does, then replaces this process with the
plugin, so the MCP client talks to the plugin directly.

stdout is the MCP protocol stream from here on. Everything here logs to stderr.
"""
from __future__ import annotations

import importlib.util
import logging
import os
import sys
from pathlib import Path
from typing import Callable, Mapping

from orchestration.stack_ports import stack_port

logger = logging.getLogger("brewctl.mcp")

REPO = Path(__file__).resolve().parent.parent
PLUGIN_ROOT = REPO / "COMPUTE" / "plugins" / "cofiswarm_mcp"
WRITE_ENV = "MATRIX_MCP_ALLOW_WRITE"

ExecFn = Callable[[str, list[str], dict[str, str]], object]


def _has_module(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def run_mcp(args, *, env: Mapping[str, str] | None = None, execv: ExecFn = os.execve) -> int:
    src = dict(os.environ if env is None else env)
    if not _has_module("mcp"):
        logger.error("the MCP plugin's dependencies are not installed in %s. Run:\n"
                     "    pip install -r %s", sys.executable, PLUGIN_ROOT / "requirements.txt")
        return 1
    proxy_url = f"http://127.0.0.1:{stack_port('MATRIX_PROXY_PORT', src)}"
    child = dict(src)
    child["PYTHONPATH"] = os.pathsep.join(p for p in (str(PLUGIN_ROOT), src.get("PYTHONPATH", "")) if p)
    if getattr(args, "allow_write", False):
        child[WRITE_ENV] = "1"
    else:
        child.pop(WRITE_ENV, None)  # a stray shell export must not turn writes on
    argv = [sys.executable, "-m", "cofiswarm_mcp", "--proxy-url", proxy_url]
    logger.info("starting cofiswarm MCP plugin: proxy=%s writes=%s", proxy_url,
                "on" if WRITE_ENV in child else "off")
    try:
        execv(sys.executable, argv, child)
    except OSError as exc:
        logger.error("could not start the MCP plugin (%s): %s", " ".join(argv), exc)
        return 1
    return 0
