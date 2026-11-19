"""Can the matrix-vllm PyTorch build drive this GPU?

vLLM's kernels come from the PyTorch/vLLM wheels in the ``matrix-vllm`` env. A
card newer than the build (an RTX 50-series, sm_120, on a cu121 wheel) fails
only once the engine starts, as an opaque CUDA error after minutes of loading.
This asks the env's own python, once, before a vLLM roster is configured:
the card's compute capability, the build's architecture list and its CUDA.

Covered when the list has the exact ``sm_XY``, an ``sm_X<Y`` of the same major
(CUDA binary compatibility), or a ``compute_Z`` PTX at or below the card.
Every failure is logged and returned as a message, never raised.
"""
from __future__ import annotations

import json
import logging
import os
import platform
import subprocess
from pathlib import Path
from typing import Callable, Iterable

from orchestration import stack_defaults

logger = logging.getLogger(__name__)

_PROBE = (
    "import json, torch\n"
    "cap = list(torch.cuda.get_device_capability(0)) if torch.cuda.is_available() else None\n"
    "print(json.dumps({'cap': cap, 'archs': torch.cuda.get_arch_list(), 'cuda': torch.version.cuda}))\n"
)
_PROBE_TIMEOUT_S = 60
Runner = Callable[..., subprocess.CompletedProcess]


def vllm_python(home: str | Path | None = None, roots: Iterable[str] | None = None) -> str | None:
    """The interpreter the proxy spawns vLLM with (mirrors matrix_env.cpp)."""
    override = os.environ.get("MATRIX_VLLM_PYTHON")
    if override:
        return override
    home = str(home) if home is not None else str(Path.home())
    env = stack_defaults.vllm_env_name()
    for root in roots if roots is not None else stack_defaults.mlx_search_roots(home):
        if not root:
            continue
        py = Path(root) / "envs" / env / "bin" / "python3"
        if py.is_file():
            return str(py)
    return None


def _covered(cap: tuple[int, int], archs: list[str]) -> bool:
    major, minor = cap
    for a in archs:
        kind, _, num = a.partition("_")
        if not num.isdigit() or len(num) < 2:
            continue
        a_major, a_minor = int(num[:-1]), int(num[-1])
        if kind == "sm" and a_major == major and a_minor <= minor:
            return True
        if kind == "compute" and (a_major, a_minor) <= (major, minor):
            return True
    return False


def fp8_advice(cap: tuple[int, int]) -> str | None:
    """Advisory only: FP8 needs 8.9+ for native kernels."""
    if tuple(cap) < (8, 9):
        return (f"compute capability {cap[0]}.{cap[1]} is below 8.9: FP8 models run through slower "
                "weight-only kernels here; prefer AWQ/GPTQ models")
    return None


def vllm_arch_problem(python: str, run: Runner = subprocess.run) -> str | None:
    """None when the build covers the card, else one line saying what to do."""
    try:
        proc = run([python, "-c", _PROBE], capture_output=True, text=True, timeout=_PROBE_TIMEOUT_S)
    except (OSError, subprocess.SubprocessError) as exc:
        logger.error("vLLM arch probe could not run %s: %s", python, exc)
        return f"cannot run the vLLM python {python} ({exc}); check MATRIX_VLLM_PYTHON or the matrix-vllm env"
    if proc.returncode != 0:
        tail = (proc.stderr or "").strip().splitlines()[-1:] or ["no output"]
        logger.error("vLLM arch probe failed in %s (rc=%s): %s", python, proc.returncode, tail[0])
        return f"the vLLM python {python} could not report its GPU (rc={proc.returncode}: {tail[0]})"
    try:
        info = json.loads(proc.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError) as exc:
        logger.error("vLLM arch probe in %s printed no JSON: %s", python, exc)
        return f"the vLLM python {python} gave an unreadable GPU report"

    if not info.get("cap"):
        return f"no CUDA device visible to {python}; vLLM needs an NVIDIA GPU and driver"
    cap = (int(info["cap"][0]), int(info["cap"][1]))
    archs = [str(a) for a in info.get("archs") or []]
    advice = fp8_advice(cap)
    if advice:
        logger.warning("vLLM: %s", advice)
    if _covered(cap, archs):
        return None
    sm = f"sm_{cap[0]}{cap[1]}"
    need = " Blackwell (sm_100/sm_120) needs a CUDA 12.8+ build." if cap[0] >= 10 else ""
    return (f"GPU {sm} (compute capability {cap[0]}.{cap[1]}) is not in the PyTorch build of {python} "
            f"({', '.join(archs) or 'no architectures'}; CUDA {info.get('cuda') or 'unknown'}).{need} "
            "Reinstall the matrix-vllm env with a matching wheel: bash ccc_scripts/install-linux-vllm.sh --force")


def host_vllm_problem() -> str | None:
    """The check for this host: no vLLM env at all is also a problem."""
    python = vllm_python()
    if python is None:
        return (f"no {stack_defaults.vllm_env_name()} env found; install it with "
                "bash ccc_scripts/install-linux-vllm.sh, or set MATRIX_VLLM_PYTHON")
    return vllm_arch_problem(python)


def roster_vllm_problem(agents: list, check: Callable[[], str | None] | None = None) -> str | None:
    """Run `check` (default: host_vllm_problem) only when the roster has a vLLM agent."""
    if not any(isinstance(a, dict) and "vllm" in (a.get("backend"), a.get("engine")) for a in agents):
        return None
    return (check or host_vllm_problem)()


def check_line() -> str | None:
    """`brewctl check`'s vLLM line; None on macOS or with no matrix-vllm env."""
    if platform.system() == "Darwin":
        return None
    python = vllm_python()
    if python is None:
        return None
    problem = vllm_arch_problem(python)
    return f"vLLM GPU check: OK ({python})" if problem is None else f"vLLM GPU check: {problem}"
