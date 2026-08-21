"""brewctl shutdown — stop UI, proxy, coordinator, and every model engine."""
from __future__ import annotations

import logging
import os
import platform
import re
import subprocess
from pathlib import Path

from ._proc import kill_pids, lsof_pids_on_port, pgrep_pids
from .reap import SERVER_PATTERNS, run_reap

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
    # RAG ingest sidecar is started by brewctl up, not launch, so it is absent
    # from matrix.pids. Port 8001 is in PORTS; this name-match is the backstop
    # when lsof/ss cannot see the holder.
    ("rag-ingest-server", "RAG ingest sidecar"),
]

# Control plane, then every port an engine is known to bind.
# 8080-8090: llama inference (proxy_configure_kill_prepare.cpp) plus the
# default RAG embedder. 8100: vLLM roster. matrix-kill.sh must list these
# too — test_kill_sweep_parity.py enforces it.
PORTS = [
    3000, 3002, 3003, 8000, 8001, 8002, 5560, 5561,
    *range(8080, 8091),
    8100,
]

PID_FILE = REPO / "logs" / "matrix.pids"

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


def _recorded_pids() -> list[int]:
    """PIDs launch.py wrote. Live ones are killed first so npm's children die
    with the session leader instead of surviving as a node on :3000."""
    if not PID_FILE.is_file():
        return []
    pids: list[int] = []
    for line in PID_FILE.read_text().splitlines():
        line = line.strip()
        if not line.isdigit():
            continue
        pid = int(line)
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            continue
        except PermissionError:
            pass
        pids.append(pid)
    return pids


def _clear_pid_file(recorded: list[int]) -> None:
    """Drop the pid file so the next brewctl launch is not blocked.

    Keep any PID that is still genuinely alive — a failed kill must still
    trip launch's already-running guard rather than let a second stack bind.
    """
    still: list[int] = []
    for pid in recorded:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            continue
        except PermissionError:
            still.append(pid)
            continue
        still.append(pid)
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text("".join(f"{p}\n" for p in still))
    if still:
        print(f"  ! pid file still lists live pids={still}")
    elif PID_FILE.is_file():
        print("  pid file cleared")


def _warn_pgvector() -> None:
    """pgvector is a docker container, not a worker — down --full stops it."""
    try:
        out = subprocess.run(
            ["docker", "ps", "--filter", "name=matrix-pgvector",
             "--format", "{{.Names}}"],
            capture_output=True, text=True, check=False, timeout=5,
        )
    except FileNotFoundError:
        return
    except subprocess.TimeoutExpired:
        logger.error("docker ps timed out checking pgvector; continuing")
        return
    if out.stdout.strip():
        print("  pgvector container left running (brewctl down --full to stop it)")


def run_shutdown() -> int:
    print("=" * 60)
    recorded = _recorded_pids()
    if recorded:
        print(f"  stopping recorded launch pids={recorded}")
        survivors = kill_pids(recorded, process_group=True)
        if survivors:
            logger.error("could not kill recorded pids: %s", survivors)
            print(f"  ! still alive: {survivors}")
    else:
        print("  - no live pids in logs/matrix.pids")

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

    extra_embed = os.environ.get("RAG_EMBED_PORT", "").strip()
    ports = list(PORTS)
    if extra_embed.isdigit():
        p = int(extra_embed)
        if p not in ports:
            ports.append(p)
    for port in ports:
        pids = lsof_pids_on_port(port)
        if not pids:
            continue
        print(f"  port {port} still holds pids={pids}; killing")
        kill_pids(pids)

    # Daemonized engines (posix_spawn SETSID) reparent to init and outlive the
    # proxy. Coordinator is already down, so reap treats every model server as
    # an orphan. This is the same sweep cofiswarm-3-down.sh used to duplicate.
    print("-" * 60)
    run_reap(apply=True)

    _clear_pid_file(recorded)
    _disable_launchd()
    _warn_pgvector()

    print("-" * 60)
    blocked = lsof_pids_on_port(3000)
    if blocked:
        print(f"  ! port 3000 still blocked by {blocked}")
        return 1
    print("  port 3000 free")
    print("Shutdown complete.")
    print("=" * 60)
    return 0
