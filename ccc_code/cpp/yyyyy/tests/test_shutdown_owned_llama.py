"""`brewctl down` must select only the llama-servers this stack spawned.

shutdown.PATTERNS had a bare "llama-server" entry, so `brewctl down` killed
every llama-server on the machine — including the Go lineage's nomic embed
server on :8090 (launchd com.cofiswarm.host-rag, RunAtLoad only, so it stayed
dead until next login) and the Go launcher's inference servers, which pass
their own --slot-save-path. Ours carry --slot-save-path <MATRIX_SLOTS_DIR>, the
same marker the proxy's Shutdown and matrix-kill.sh match.

Stand-ins: `sh -c 'sleep …; :' llama-server <args>` only LOOKS like a server in
the process table. The test selects with pgrep and kills only its own tagged
stand-ins.
"""
import os
import subprocess
import time

from orchestration.lifecycle import shutdown
from orchestration.lifecycle._proc import pgrep_pids


def _llama_pattern() -> str:
    [pat] = [p for p, label in shutdown.PATTERNS if label == "llama-server"]
    return pat


def test_llama_pattern_selects_only_our_servers():
    tag = f"shutdown-test-{os.getpid()}"
    slots = shutdown.SLOTS_DIR
    fakes = {
        "ours": f"--port 0 --slot-save-path {slots}",
        "lookalike": f"--port 0 --slot-save-path {slots}2",
        "go_embed": "--embeddings --port 0",
        "go_launcher": "--port 0 --slot-save-path /Users/x/.local/state/slots",
    }
    procs = {k: subprocess.Popen(["sh", "-c", "sleep 60; :", "llama-server", *a.split(),
                                  "--alias", tag]) for k, a in fakes.items()}
    try:
        time.sleep(0.3)
        selected = set(pgrep_pids(_llama_pattern()))
        assert procs["ours"].pid in selected
        for name in ("lookalike", "go_embed", "go_launcher"):
            assert procs[name].pid not in selected, f"{name} must not be killed by brewctl down"
    finally:
        for p in procs.values():
            p.kill()
            p.wait(timeout=5)
