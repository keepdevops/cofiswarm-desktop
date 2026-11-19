"""brewctl check — running llama-server processes + their port/RAM/model, and
whether the matrix-vllm build can drive this GPU (Linux, when that env exists)."""
from __future__ import annotations

import logging
import re
from typing import Callable

from . import vllm_arch
from ._proc import pgrep_pids, ps_command, ps_rss_mb

logger = logging.getLogger(__name__)

PORT_RE = re.compile(r"--port\s+(\d+)")
MODEL_RE = re.compile(r"(models/\S+)")


def run_check(vllm_line: Callable[[], str | None] | None = None) -> int:
    pids = pgrep_pids("llama-server")
    print("--- MATRIX SWARM REAL-TIME STATUS ---")
    print(f"{'PID':<8} {'PORT':<8} {'RAM (MB)':<10} {'MODEL':<60}")
    print("-" * 86)
    for pid in pids:
        cmd = ps_command(pid)
        port_m = PORT_RE.search(cmd)
        model_m = MODEL_RE.search(cmd)
        port = port_m.group(1) if port_m else "-"
        model = model_m.group(1) if model_m else "-"
        rss = ps_rss_mb(pid)
        print(f"{pid:<8} {port:<8} {rss:<10} {model:<60}")
    print("-" * 86)
    print(f"{len(pids)} llama-server process(es) running")
    line = (vllm_line or vllm_arch.check_line)()
    if line:
        print(line)
    return 0
