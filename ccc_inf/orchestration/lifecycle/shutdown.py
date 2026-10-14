"""brewctl shutdown — stop UI, proxy, coordinator, llama/mlx workers."""
from __future__ import annotations

import logging
import platform
import re
import subprocess
from pathlib import Path

from ._owned import (
    BIN_DIR, OWNED_LLAMA_PATTERN, OWNER_MARKER_PATTERN, SLOTS_DIR, env_port,
    owned_pids_on_port, pid_is_owned, stack_ports,
)
from ._proc import kill_pids, pgrep_pids

logger = logging.getLogger(__name__)

# pgrep -f takes an ERE, and a filesystem path is full of metacharacters.
# SLOTS_DIR and OWNED_LLAMA_PATTERN live in _owned (shared with the port
# sweep's ownership check); re-exported here for callers and tests.
_BIN_DIR = re.escape(BIN_DIR)
__all__ = ["OWNED_LLAMA_PATTERN", "PATTERNS", "SLOTS_DIR", "owned_matches", "run_shutdown"]

# Each pattern only nominates candidates; run_shutdown kills a candidate only
# if _owned.pid_is_owned confirms it. Bare names used to be enough — "mlx_lm"
# killed MLX servers other tools started and a user's own mlx_lm conversion, and
# "npm.*start" any npm start on the machine. "serve.*3000" and "llama_server"
# were dropped: nothing in this repo starts either.
PATTERNS = [
    ("npm.*start", "npm start (UI)"),
    (rf"{_BIN_DIR}/proxy", "proxy"),
    (rf"{_BIN_DIR}/coordinator", "coordinator"),
    (OWNED_LLAMA_PATTERN, "llama-server"),
    # mlx_lm.server / vLLM spawned by the proxy, marked -X matrix_owner=<slots>
    (OWNER_MARKER_PATTERN, "mlx/vllm servers"),
    # MS-142: orchestrate sidecar replaces Python MLX coordinator on :3003
    ("orchestration.mlx_coordinator.sidecar", "orchestrate sidecar"),
    # Session file workspace sidecar on :8002 (CodeMirror editor backend)
    ("orchestration.files.service", "files sidecar"),
]

# `npm start` names no path on its command line; it is ours if it runs in REPO.
_OWNED_BY_CWD = {"npm start (UI)"}


LAUNCHD_PLIST = Path.home() / "Library/LaunchAgents/com.xxxxx.swarm-dashboard.plist"
DISABLED_PLIST = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.xxxxx.swarm-dashboard</string>
    <key>Disabled</key>
    <true/>
</dict>
</plist>
"""


def _disable_launchd() -> None:
    """Park the dashboard launchd job disabled — macOS only.

    Linux has no launchctl: running this unconditionally created a bogus
    ~/Library/LaunchAgents tree and then raised FileNotFoundError out of
    subprocess.run (check=False does not cover a missing executable), so
    `brewctl down` traced back after killing the processes. There is no
    systemd unit to stop on Linux, so the whole step is skipped there.
    """
    if platform.system() != "Darwin":
        print("  launchd: skipped (not macOS)")
        return
    LAUNCHD_PLIST.parent.mkdir(parents=True, exist_ok=True)
    LAUNCHD_PLIST.write_text(DISABLED_PLIST)
    try:
        subprocess.run(["launchctl", "unload", str(LAUNCHD_PLIST)],
                       capture_output=True, check=False)
    except FileNotFoundError as exc:
        logger.error("launchctl not available: %s", exc)


def owned_matches(pattern: str, label: str) -> list[int]:
    """pgrep candidates for one PATTERNS entry that are confirmed ours."""
    pids = []
    for pid in pgrep_pids(pattern):
        if pid_is_owned(pid, by_cwd=label in _OWNED_BY_CWD):
            pids.append(pid)
        else:
            logger.warning("%s: pid %d matches %r but is not ours; leaving it",
                           label, pid, pattern)
            print(f"  ! {label}: pid {pid} is not ours — leaving it")
    return pids


def run_shutdown() -> int:
    print("=" * 60)
    for pattern, label in PATTERNS:
        pids = owned_matches(pattern, label)
        if not pids:
            print(f"  - no process matching {pattern!r}")
            continue
        print(f"  stopping {label}: pids={pids}")
        survivors = kill_pids(pids)
        if survivors:
            logger.error("could not kill %s: %s", label, survivors)
            print(f"  ! still alive: {survivors}")

    # Ports come from the same overrides the launchers read; only our own
    # listeners are killed (see _owned for why).
    for port in stack_ports():
        pids = owned_pids_on_port(port)
        if not pids:
            continue
        print(f"  port {port} still holds pids={pids}; killing")
        survivors = kill_pids(pids)
        if survivors:
            logger.error("port %d: pids still alive after kill: %s", port, survivors)

    _disable_launchd()

    print("-" * 60)
    ui_port = env_port("MATRIX_UI_PORT", 3000)
    blocked = owned_pids_on_port(ui_port)
    if blocked:
        print(f"  ! port {ui_port} still blocked by {blocked}")
        return 1
    print(f"  port {ui_port} free of stack processes")
    print("Shutdown complete.")
    print("=" * 60)
    return 0
