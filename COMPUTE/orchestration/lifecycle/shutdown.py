"""brewctl shutdown — stop UI, proxy, coordinator, and every model engine."""
from __future__ import annotations

import logging
import re

from ._owned import (
    BIN_DIR, OWNED_LLAMA_PATTERN, OWNER_MARKER_PATTERN, SLOTS_DIR,
    owned_pids_on_port, pid_is_owned, stack_port, stack_ports,
)
from ._proc import kill_pids, pgrep_pids
from .reap import SERVER_PATTERNS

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
    ("orchestration.orchestrate.sidecar", "orchestrate sidecar"),
]

# `npm start` names no path on its command line; it is ours if it runs in REPO.
_OWNED_BY_CWD = {"npm start (UI)"}
# Retitled vLLM worker: no repo path and no owner marker left on argv.
_UNMARKED_OWNED = {"vllm engine worker"}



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
