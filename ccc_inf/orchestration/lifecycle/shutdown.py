"""brewctl shutdown — stop UI, proxy, coordinator, and every model engine."""
from __future__ import annotations

import logging
import os
import platform
import re
import subprocess
from pathlib import Path

from ._proc import kill_pids, lsof_pids_on_port, pgrep_pids
from .reap import SERVER_PATTERNS

logger = logging.getLogger(__name__)

REPO = Path(__file__).resolve().parents[3]

# The proxy/coordinator are spawned as <bin_dir>/proxy with bin_dir defaulting
# to REPO (see launch.py), so match on this repo's own path — the old
# "matrix-project/proxy" is the third lineage's layout and matched nothing here
# on either OS, leaving both daemons to the port sweep below.
_bin_dir = os.environ.get("MATRIX_BIN_DIR", "").strip() or str(REPO)
# pgrep -f takes an ERE, and a filesystem path is full of metacharacters.
_BIN_DIR = re.escape(_bin_dir.rstrip("/"))

# Legacy spelling variants the proxy no longer emits but old processes may still
# carry. reap.SERVER_PATTERNS covers the engines the proxy spawns today.
_LEGACY_ENGINE_PATTERNS = ("llama_server", "mlx-lm")

PATTERNS = [
    ("npm.*start", "npm start (UI)"),
    ("serve.*3000", "static serve"),
    (rf"{_BIN_DIR}/proxy", "proxy"),
    (rf"{_BIN_DIR}/coordinator", "coordinator"),
    # Engines are DERIVED from reap.SERVER_PATTERNS rather than restated. The
    # two lists were meant to stay in step and a comment said so, but vLLM was
    # added to reap only: `brewctl down` then left a vLLM engine holding the
    # entire GPU (11.3 GB of a 12 GB card), and the next launch could not
    # allocate. Deriving makes that drift impossible instead of merely discouraged.
    *((pattern, pattern) for pattern in SERVER_PATTERNS),
    *((pattern, pattern) for pattern in _LEGACY_ENGINE_PATTERNS),
    # MS-142: orchestrate sidecar replaces Python MLX coordinator on :3003
    ("orchestration.orchestrate.sidecar", "orchestrate sidecar"),
    # Pre-rename spelling. The package was orchestration.mlx_coordinator until it
    # was renamed to match what it actually is (the sidecar has no mlx
    # dependency). A stack started before the rename still carries the old
    # module string in its argv, and pgrep matches argv, not the file on disk —
    # so without this entry `brewctl down` would silently leave it running on
    # :3003 and the next launch would fail to bind.
    ("orchestration.mlx_coordinator.sidecar", "orchestrate sidecar (pre-rename)"),
    # Session file workspace sidecar on :8002 (CodeMirror editor backend)
    ("orchestration.files.service", "files sidecar"),
    # Sprint 60: ZMQ Subject→Observer broker (started by launch when bus is on)
    ("zmq_broker", "zmq broker"),
]

# Port 3003 is the orchestrate sidecar (MS-142); 8001 is RAG ingest;
# 8002 is the session file workspace sidecar; 5560/5561 are the ZMQ bus
# XSUB/XPUB (Sprint 60).
PORTS = [3000, 3002, 3003, 8000, 8001, 8002, 5560, 5561]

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


def run_shutdown() -> int:
    print("=" * 60)
    for pattern, label in PATTERNS:
        pids = pgrep_pids(pattern)
        if not pids:
            print(f"  - no process matching {pattern!r}")
            continue
        print(f"  stopping {label}: pids={pids}")
        survivors = kill_pids(pids)
        if survivors:
            logger.error("could not kill %s: %s", label, survivors)
            print(f"  ! still alive: {survivors}")

    for port in PORTS:
        pids = lsof_pids_on_port(port)
        if not pids:
            continue
        print(f"  port {port} still holds pids={pids}; killing")
        kill_pids(pids)

    _disable_launchd()

    print("-" * 60)
    blocked = lsof_pids_on_port(3000)
    if blocked:
        print(f"  ! port 3000 still blocked by {blocked}")
        return 1
    print("  port 3000 free")
    print("Shutdown complete.")
    print("=" * 60)
    return 0
