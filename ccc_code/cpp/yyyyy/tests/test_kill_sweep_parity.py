"""matrix-kill.sh must sweep every engine lifecycle/reap.py knows about.

reap.py, shutdown.py and matrix-kill.sh all have to agree on what counts as a
model engine. The Python two derive from reap.SERVER_PATTERNS, so they cannot
drift. matrix-kill.sh cannot: it is the fallback for a broken conda env, so it
must run without Python and therefore restates the list in bash.

That restatement is exactly where the drift happened. vLLM was added to reap.py
but not here, so `matrix-kill.sh` left a vLLM engine holding an entire 12 GB
card and the next launch could not allocate. This test is the guard the bash
side cannot get from an import.
"""
from __future__ import annotations

import pathlib
import re
import sys

import pytest

REPO = pathlib.Path(__file__).resolve().parents[4]
KILL_SH = REPO / "ccc_scripts" / "matrix-kill.sh"

sys.path.insert(0, str(REPO / "ccc_inf"))


def _kill_sh_text() -> str:
    if not KILL_SH.is_file():
        pytest.fail(f"matrix-kill.sh not found at {KILL_SH}")
    return KILL_SH.read_text()


def test_kill_sh_covers_every_reap_pattern():
    """Each reap.SERVER_PATTERNS entry appears in the bash sweep."""
    from orchestration.lifecycle.reap import SERVER_PATTERNS

    text = _kill_sh_text()
    missing = [p for p in SERVER_PATTERNS if p not in text]
    assert not missing, (
        f"matrix-kill.sh does not sweep {missing}. Add them to the pkill -f "
        f"alternation; an engine missing here survives the emergency kill still "
        f"holding the GPU."
    )


def test_kill_sh_sweeps_vllm_engine_core():
    """The retitled worker, specifically — it is where the weights live.

    'vllm.entrypoints' alone is not enough: the engine worker rewrites its
    process title to VLLM::EngineCore and keeps the model resident.
    """
    text = _kill_sh_text()
    assert "VLLM::" in text, "matrix-kill.sh must match the retitled VLLM:: worker"
    assert "vllm.entrypoints" in text, "matrix-kill.sh must match the vLLM API server"


def test_kill_sh_sweeps_both_sidecar_spellings():
    """The orchestrate sidecar package was renamed; pkill matches argv.

    A stack started before the mlx_coordinator -> orchestrate rename still
    carries the old module string, so both must be swept or it survives on :3003
    and the next launch cannot bind.
    """
    text = _kill_sh_text()
    for spelling in ("orchestrate", "mlx_coordinator"):
        assert spelling in text, f"matrix-kill.sh must sweep the {spelling} sidecar"


def test_kill_sh_frees_every_shutdown_port():
    """matrix-kill.sh must free every port brewctl down frees.

    Both now read the port table in ccc_config/stack-defaults.json — shutdown
    through _owned.stack_ports(), matrix-kill.sh through stack-ports.sh — so
    the guard is that the two readers return the same set and that the bash
    script builds its list from its reader rather than a hand-kept copy.
    """
    import os
    import subprocess

    from orchestration.lifecycle._owned import stack_ports

    text = _kill_sh_text()
    assert "stack-ports.sh" in text and "< <(stack_ports)" in text, (
        "matrix-kill.sh must build PORTS from stack-ports.sh, not a hand-kept list")

    # Defaults only: no port overrides from the caller's environment.
    env = {k: v for k, v in os.environ.items()
           if not k.endswith("_PORT") and k != "MLX_COORD_PORT"}
    repo = pathlib.Path(__file__).resolve().parents[4]
    out = subprocess.run(["bash", "-c", ". ccc_scripts/stack-ports.sh; stack_ports"],
                         cwd=repo, env=env, capture_output=True, text=True, check=False)
    assert out.returncode == 0, out.stderr
    sh_ports = {int(p) for p in out.stdout.split()}
    py_ports = set(stack_ports(env))
    assert sh_ports == py_ports, (
        f"bash frees {sorted(sh_ports)}, brewctl down frees {sorted(py_ports)} — "
        f"a port only one side knows stays held when the other runs.")
