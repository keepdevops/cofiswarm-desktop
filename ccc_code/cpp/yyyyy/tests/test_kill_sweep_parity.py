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
    """Ports in shutdown.PORTS must also be in the bash PORTS array."""
    from orchestration.lifecycle.shutdown import PORTS as PY_PORTS

    text = _kill_sh_text()
    m = re.search(r"^PORTS=\(([^)]*)\)", text, re.MULTILINE)
    assert m, "matrix-kill.sh must define a PORTS=(...) array"
    raw = m.group(1)
    # 8090 is written as "${RAG_EMBED_PORT:-8090}", so match the defaults too.
    sh_ports = {int(n) for n in re.findall(r"\d+", raw)}
    missing = sorted(p for p in PY_PORTS if p not in sh_ports)
    assert not missing, (
        f"matrix-kill.sh PORTS is missing {missing} from shutdown.PORTS — those "
        f"ports stay held when brewctl down cannot run."
    )


def test_kill_sh_port_sweep_is_listen_only():
    """Unfiltered lsof -ti :PORT returns clients and can kill the caller's shell."""
    text = _kill_sh_text()
    assert "-sTCP:LISTEN" in text
    assert "-tlnp" in text  # ss listen-only fallback
    assert "lsof -nP" in text


def test_shutdown_ports_cover_llama_and_vllm():
    """Inference ports used to live only in the C++ configure kill list.

    brewctl shutdown then left llama :8084-8088 and vLLM :8100 bound, because
    PORTS was control-plane-only and engines were name-matched — a renamed
    binary or a VLLM:: worker with no argv slipped through.
    """
    from orchestration.lifecycle.shutdown import PORTS
    for port in (8084, 8085, 8086, 8088, 8090, 8100):
        assert port in PORTS, f"shutdown.PORTS missing inference port {port}"
