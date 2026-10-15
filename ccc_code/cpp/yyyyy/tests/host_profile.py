"""What this machine can actually run — shared by the platform-aware tests.

The suite runs on hosts that differ in ways the code genuinely branches on:
Apple Silicon with Metal and MLX, Linux with an NVIDIA card, Linux with an AMD
card, and CPU-only Linux with neither. A test that hardcodes one of those is
not portable, and a test that skips silently on the others hides real breakage.
So each such test states its requirement here, and every run prints the profile
(see conftest.pytest_report_header) — a platform-conditional failure should be
diagnosable from the log without rerunning it on the reporter's machine.

Detection is NOT reimplemented here. gpu_present() and llama_server_path() live
in orchestration.memory_utils and are what the runtime itself uses; a second
copy in the tests would drift and then assert about a host neither the
coordinator nor brewctl believes in. This module adds only what the runtime has
no reason to care about: which GPU *vendor*, whether MLX imports, and the
expected per-platform defaults the tests assert against.
"""
from __future__ import annotations

import functools
import importlib.util
import os
import platform
import shutil
import sys
from pathlib import Path

import pytest

# tests/ -> yyyyy -> cpp -> ccc_code -> repo root
REPO_ROOT = Path(__file__).resolve().parents[4]
_CCC_INF = str(REPO_ROOT / "ccc_inf")
if _CCC_INF not in sys.path:                      # conftest does this too; be
    sys.path.insert(0, _CCC_INF)                  # importable on its own as well

from orchestration import memory_utils  # noqa: E402

# Kernel nodes that identify the GPU vendor. NVIDIA's are also in
# memory_utils._GPU_DEVICE_PATHS, which answers only "is there a GPU" — the
# vendor split matters here because gpu_layers means different things to a
# CUDA build than to a Metal one.
_NVIDIA_NODES = ("/proc/driver/nvidia/version", "/dev/nvidiactl")
_ROCM_NODES = ("/dev/kfd",)

# Per-platform model dir. Must match cpp_core/src/matrix_env.cpp — see
# test_default_model_dir_matches_cpp, which asserts exactly that.
MODEL_DIR_DARWIN = "/Users/Shared/llama/models"
MODEL_DIR_LINUX = "/opt/matrix/models"


def os_kind() -> str:
    """'darwin', 'linux', or the lowercased platform.system() for anything else."""
    return platform.system().lower()


@functools.lru_cache(maxsize=1)
def gpu_kind() -> str:
    """'metal', 'cuda', 'rocm' or 'none'.

    Gated on memory_utils.gpu_present() so this can never claim a GPU the
    runtime does not see. The vendor split is then decided by kernel device
    nodes rather than by the presence of nvidia-smi, which installs fine on a
    machine with no card in it.
    """
    if os_kind() == "darwin":
        return "metal"                # unified memory; always GPU-capable
    if not memory_utils.gpu_present():
        return "none"
    if any(os.path.exists(p) for p in _NVIDIA_NODES) or shutil.which("nvidia-smi"):
        return "cuda"
    if any(os.path.exists(p) for p in _ROCM_NODES) or shutil.which("rocm-smi"):
        return "rocm"
    return "none"


def has_gpu() -> bool:
    return gpu_kind() != "none"


@functools.lru_cache(maxsize=1)
def has_mlx() -> bool:
    """True when the MLX stack is importable.

    find_spec rather than a real import: importing mlx_lm pulls in Metal and
    costs seconds, and this is called during collection.
    """
    if os_kind() != "darwin":
        return False                  # MLX is Apple-only; don't even probe
    return all(importlib.util.find_spec(m) is not None
               for m in ("mlx", "mlx_lm"))


def llama_server() -> str | None:
    """Resolved llama-server, or None. Delegates to the runtime's own resolver."""
    return memory_utils.llama_server_path()


def expected_model_dir() -> str:
    """MATRIX_MODEL_DIR default for this platform, ignoring any env override.

    Deliberately not reading MATRIX_MODEL_DIR: the tests using this assert what
    the *default* should be when nothing is set, which is the case that broke
    (manager.py returned "" on Linux, and setdefault wrote that in as an
    empty-but-present value that shadowed every downstream fallback).
    """
    return MODEL_DIR_DARWIN if os_kind() == "darwin" else MODEL_DIR_LINUX


def expected_embedder() -> str:
    """RAG embedder default. Mirrors lifecycle/full.py::_platform_default_embedder.

    MLXEmbedder imports mlx_embedding_models, which exists only on Apple
    Silicon, so a Linux host defaulting to 'mlx' fails on its first embed.
    """
    return "mlx" if os_kind() == "darwin" else "llama"


def profile() -> dict:
    """Everything above as a dict, for assertion messages and the run header."""
    return {
        "os": os_kind(),
        "arch": platform.machine(),
        "gpu": gpu_kind(),
        "mlx": has_mlx(),
        "llama_server": llama_server(),
        "model_dir": expected_model_dir(),
        "embedder": expected_embedder(),
        "backend": memory_utils.preferred_backend(),
        "available_gb": memory_utils.get_available_memory_gb(),
    }


def describe() -> str:
    """One-line host summary. Goes in the pytest header and failure messages."""
    p = profile()
    return (f"{p['os']}/{p['arch']} gpu={p['gpu']} mlx={p['mlx']} "
            f"backend={p['backend']} ram_avail={p['available_gb']:.1f}GB "
            f"llama-server={p['llama_server'] or 'NOT FOUND'}")


# --- requirement markers ----------------------------------------------------
# Each carries the profile in its skip reason, so a skipped run still says WHY
# on that host rather than just naming the marker.

requires_darwin = pytest.mark.skipif(
    os_kind() != "darwin", reason=f"macOS-only; host is {describe()}")

requires_linux = pytest.mark.skipif(
    os_kind() != "linux", reason=f"Linux-only; host is {describe()}")

requires_gpu = pytest.mark.skipif(
    not has_gpu(), reason=f"needs a GPU; host is {describe()}")

requires_cpu_only = pytest.mark.skipif(
    has_gpu(), reason=f"asserts CPU-only behaviour; host is {describe()}")

requires_mlx = pytest.mark.skipif(
    not has_mlx(), reason=f"needs the MLX stack; host is {describe()}")

requires_llama_server = pytest.mark.skipif(
    llama_server() is None,
    reason=f"needs a built llama-server; host is {describe()}")
