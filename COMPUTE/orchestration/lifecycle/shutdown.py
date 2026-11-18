"""brewctl shutdown — stop UI, proxy, coordinator, and every model engine."""
from __future__ import annotations

import logging
import platform
import re
import subprocess
from pathlib import Path

from ._owned import (
    BIN_DIR, OWNED_LLAMA_PATTERN, OWNER_MARKER_PATTERN, SLOTS_DIR,
    owned_pids_on_port, pid_is_owned, stack_port, stack_ports,
)
from ._proc import kill_pids, pgrep_pids
from .reap import SERVER_PATTERNS

from cari_store.launchd_repo import LaunchdRepo

logger = logging.getLogger(__name__)

# pgrep -f takes an ERE, and a filesystem path is full of metacharacters.
# SLOTS_DIR and OWNED_LLAMA_PATTERN live in _owned (shared with the port
# sweep's ownership check); re-exported here for callers and tests.
_BIN_DIR = re.escape(BIN_DIR)
__all__ = ["OWNED_LLAMA_PATTERN", "PATTERNS", "SLOTS_DIR", "owned_matches", "run_shutdown"]

# Each pattern only nominates candidates; run_shutdown kills a candidate only
# if _owned.pid_is_owned confirms it, except the retitled vLLM worker below.
# Bare names used to be enough — "mlx_lm" killed MLX servers other tools started
# and a user's own mlx_lm conversion, and "npm.*start" any npm start on the
# machine. "serve.*3000" and "llama_server" were dropped: nothing in this repo
# starts either. llama-server and marked Python servers (mlx_lm, vllm.entrypoints)
# stay on the ownership patterns. SERVER_PATTERNS is still imported so a missing
# vLLM spelling fails the assertion below instead of drifting again.
_COVERED = {"llama-server", "llama_cpp.server", "mlx_lm", "vllm.entrypoints"}
_missing = [p for p in SERVER_PATTERNS if p not in _COVERED and p != "VLLM::"]
if _missing:
    logger.error("shutdown PATTERNS does not account for reap patterns %s", _missing)

PATTERNS = [
    ("npm.*start", "npm start (UI)"),
    (rf"{_BIN_DIR}/proxy", "proxy"),
    (rf"{_BIN_DIR}/coordinator", "coordinator"),
    (OWNED_LLAMA_PATTERN, "llama-server"),
    # mlx_lm.server / vLLM API server spawned by the proxy, marked
    # -X matrix_owner=<slots>. vllm.entrypoints is covered here.
    (OWNER_MARKER_PATTERN, "mlx/vllm servers"),
    # The engine worker rewrites its title to VLLM::EngineCore and keeps no
    # arguments, so the marker above never matches it — and it is the process
    # holding the GPU. Named from reap.SERVER_PATTERNS; owned_matches lets this
    # one label through because the title itself is the marker.
    ("VLLM::", "vllm engine worker"),
    # MS-142: orchestrate sidecar replaces Python MLX coordinator on :3003
    ("orchestration.orchestrate.sidecar", "orchestrate sidecar"),
    # Pre-rename spelling. The package was orchestration.mlx_coordinator until it
    # was renamed to match what it actually is (the sidecar has no mlx
    # dependency). A stack started before the rename still carries the old
    # module string in its argv, and pgrep matches argv, not the file on disk —
    # so without this entry `brewctl down` would silently leave it running on
    # :3003 and the next launch would fail to bind.
    ("orchestration.mlx_coordinator.sidecar", "orchestrate sidecar (pre-rename)"),
    # The files sidecar (:8002) was removed (unused since 6cd2c6f); a stack
    # started before that still runs it, so `brewctl down` must still stop it.
    ("orchestration.files.service", "files sidecar"),
]

# `npm start` names no path on its command line; it is ours if it runs in REPO.
_OWNED_BY_CWD = {"npm start (UI)"}
# Retitled vLLM worker: no repo path and no owner marker left on argv.
_UNMARKED_OWNED = {"vllm engine worker"}


LAUNCHD_LABEL = "com.xxxxx.swarm-dashboard"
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


def _disable_launchd(plist: LaunchdRepo | None = None) -> None:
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
    plist = plist or LaunchdRepo.user_agent(LAUNCHD_LABEL)
    try:
        plist.write(DISABLED_PLIST)
    except OSError as exc:  # the repo logged it; still try to unload the job
        logger.error("launchd: could not park %s disabled: %s", plist.path, exc)
    try:
        subprocess.run(["launchctl", "unload", str(plist.path)],
                       capture_output=True, check=False)
    except FileNotFoundError as exc:
        logger.error("launchctl not available: %s", exc)


def owned_matches(pattern: str, label: str) -> list[int]:
    """pgrep candidates for one PATTERNS entry that are confirmed ours."""
    pids = []
    for pid in pgrep_pids(pattern):
        if label in _UNMARKED_OWNED or pid_is_owned(pid, by_cwd=label in _OWNED_BY_CWD):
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
    ui_port = stack_port("MATRIX_UI_PORT")
    blocked = owned_pids_on_port(ui_port)
    if blocked:
        print(f"  ! port {ui_port} still blocked by {blocked}")
        return 1
    print(f"  port {ui_port} free of stack processes")
    print("Shutdown complete.")
    print("=" * 60)
    return 0
