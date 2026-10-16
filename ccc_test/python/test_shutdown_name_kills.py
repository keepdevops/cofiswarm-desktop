"""`brewctl down`'s name-based kills must select only this stack's processes.

PATTERNS used bare names: "mlx_lm" killed MLX servers other tools started and a
user's own `mlx_lm convert`, and "npm.*start" any npm start on the machine.
Now a pattern only nominates candidates and shutdown.owned_matches keeps the
ones that are ours: mlx/vllm by the proxy's `-X matrix_owner=<slots>` marker,
npm start by running in this repo.

Stand-ins: `sh -c 'sleep …; :' <fake argv>` only LOOKS like the process in the
process table. Nothing here kills anything but its own tagged stand-ins.
"""
import os
import subprocess
import time

from orchestration.lifecycle import _owned, shutdown


def _label(label: str) -> str:
    [pat] = [p for p, lbl in shutdown.PATTERNS if lbl == label]
    return pat


def test_no_bare_name_patterns_remain():
    pats = [p for p, _ in shutdown.PATTERNS]
    for bare in ("mlx_lm", "mlx-lm", "llama_server", "serve.*3000"):
        assert bare not in pats


def test_owned_matches_selects_only_ours(tmp_path):
    tag = f"name-kill-test-{os.getpid()}"
    slots = shutdown.SLOTS_DIR
    fakes = {  # name: (argv, cwd)
        "ours_mlx": (f"python3 -X matrix_owner={slots} -m mlx_lm server", None),
        "lookalike_mlx": (f"python3 -X matrix_owner={slots}2 -m mlx_lm server", None),
        "other_mlx": ("python3 -m mlx_lm server --port 0", None),
        "user_convert": ("python3 -m mlx_lm convert --hf-path x", None),
        "ours_npm": ("npm-start-standin", str(_owned.REPO)),
        "other_npm": ("npm-start-standin", str(tmp_path)),
    }
    procs = {k: subprocess.Popen(["sh", "-c", "sleep 60; :", *argv.split(), "--alias", tag],
                                 cwd=cwd)
             for k, (argv, cwd) in fakes.items()}
    try:
        time.sleep(0.3)
        marked = set(shutdown.owned_matches(_label("mlx/vllm servers"), "mlx/vllm servers"))
        npm = set(shutdown.owned_matches(_label("npm start (UI)"), "npm start (UI)"))
        pid = {k: p.pid for k, p in procs.items()}

        assert pid["ours_mlx"] in marked
        assert pid["ours_npm"] in npm
        for name in ("lookalike_mlx", "other_mlx", "user_convert"):
            assert pid[name] not in marked, f"{name} must not be killed by brewctl down"
        assert pid["other_npm"] not in npm, "npm start outside this repo is not ours"
    finally:
        for p in procs.values():
            p.kill()
            p.wait(timeout=5)
