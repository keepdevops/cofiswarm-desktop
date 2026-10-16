"""Tests for orchestration/memory_utils.py (cross-platform memory + backend selection)."""
from __future__ import annotations

from unittest.mock import mock_open, patch

import pytest

from orchestration import memory_utils


def test_linux_snapshot_from_meminfo():
    meminfo_text = (
        "MemTotal:        33554432 kB\n"
        "MemAvailable:    16777216 kB\n"
        "MemFree:          8388608 kB\n"
        "Buffers:           512000 kB\n"
        "Cached:           1024000 kB\n"
    )

    with patch("orchestration.memory_utils.open", mock_open(read_data=meminfo_text)):
        snap = memory_utils._linux_snapshot()

    assert snap["ok"] is True
    assert snap["total_gb"] == pytest.approx(32.0, abs=0.2)
    assert snap["free_gb"] == pytest.approx(16.0, abs=0.2)
    assert snap["used_gb"] == pytest.approx(16.0, abs=0.2)


def test_get_available_memory_gb_uses_snapshot():
    with patch.object(memory_utils, "get_host_memory_snapshot", return_value={
        "ok": True, "free_gb": 24.5,
    }):
        assert memory_utils.get_available_memory_gb() == 24.5


def test_get_available_memory_gb_fallback():
    with patch.object(memory_utils, "get_host_memory_snapshot", return_value={"ok": False}):
        assert memory_utils.get_available_memory_gb() == memory_utils._FALLBACK_AVAILABLE_GB


def test_preferred_backend_darwin():
    with patch("platform.system", return_value="Darwin"):
        assert memory_utils.preferred_backend() == "mlx"


def test_preferred_backend_linux_vllm():
    with patch("platform.system", return_value="Linux"), \
         patch.object(memory_utils.shutil, "which", return_value="/usr/bin/nvidia-smi"), \
         patch.object(memory_utils, "docker_vllm_reachable", return_value=True):
        assert memory_utils.preferred_backend() == "vllm"


def test_preferred_backend_linux_llama_fallback():
    with patch("platform.system", return_value="Linux"), \
         patch.object(memory_utils.shutil, "which", side_effect=lambda cmd: "/bin/llama-server" if cmd == "llama-server" else None), \
         patch.object(memory_utils, "docker_vllm_reachable", return_value=False):
        assert memory_utils.preferred_backend() == "llama.cpp"


def test_preferred_backend_linux_cpu_only_never_vllm():
    """No GPU + no llama-server must not fall back to vLLM (VRAM billed on a CPU box)."""
    with patch("platform.system", return_value="Linux"), \
         patch.object(memory_utils, "gpu_present", return_value=False), \
         patch.object(memory_utils, "llama_server_path", return_value=None), \
         patch.object(memory_utils, "docker_vllm_reachable", return_value=False):
        assert memory_utils.preferred_backend() == "llama.cpp"


def test_preferred_backend_linux_gpu_without_vllm_port():
    """A GPU host with no reachable vLLM still prefers a resolvable llama-server."""
    with patch("platform.system", return_value="Linux"), \
         patch.object(memory_utils, "gpu_present", return_value=True), \
         patch.object(memory_utils, "llama_server_path", return_value="/opt/cofiswarm-desktop/llama-server"), \
         patch.object(memory_utils, "docker_vllm_reachable", return_value=False):
        assert memory_utils.preferred_backend() == "llama.cpp"


def test_mode_memory_weight_scale_cpu_only_is_unscaled():
    """The 1.15x surcharge is VRAM overhead — a CPU-only host must not pay it."""
    with patch("platform.system", return_value="Linux"), \
         patch.object(memory_utils, "preferred_backend", return_value="llama.cpp"):
        assert memory_utils.mode_memory_weight_scale() == 1.0


def test_llama_server_path_prefers_matrix_env(tmp_path):
    binary = tmp_path / "llama-server"
    binary.write_text("#!/bin/sh\n")
    binary.chmod(0o755)
    with patch.dict(memory_utils.os.environ, {"MATRIX_LLAMA_SERVER": str(binary)}, clear=False):
        assert memory_utils.llama_server_path() == str(binary)


def test_llama_server_path_finds_matrix_prefix_tree(tmp_path):
    """The blessed Linux install is never on PATH — probe MATRIX_PREFIX."""
    binary = tmp_path / "llama.cpp" / "build" / "bin" / "llama-server"
    binary.parent.mkdir(parents=True)
    binary.write_text("#!/bin/sh\n")
    binary.chmod(0o755)
    env = {"MATRIX_PREFIX": str(tmp_path), "MATRIX_LLAMA_SERVER": ""}
    with patch.dict(memory_utils.os.environ, env, clear=False), \
         patch.object(memory_utils.shutil, "which", return_value=None):
        assert memory_utils.llama_server_path() == str(binary)


def test_gpu_present_false_without_nvidia_smi_or_devices():
    with patch("platform.system", return_value="Linux"), \
         patch.object(memory_utils.shutil, "which", return_value=None), \
         patch.object(memory_utils.os.path, "exists", return_value=False):
        assert memory_utils.gpu_present() is False


def test_host_memory_snapshot_shape():
    snap = memory_utils.get_host_memory_snapshot()
    assert "ok" in snap
    assert "platform" in snap
    assert "source" in snap
    assert snap["source"] == "host"


def test_required_memory_gb_scales_with_mode():
    with patch.object(memory_utils, "mode_memory_weight_scale", return_value=1.0), \
         patch.object(memory_utils, "gb_per_weight", return_value=4.0):
        assert memory_utils.required_memory_gb("map_reduce") == 12.0
        assert memory_utils.required_memory_gb("speculative") == 8.0


def test_gb_per_weight_unchanged_at_and_above_reference_host():
    """16 GB and larger hosts keep the calibrated 4.0 exactly — no regression."""
    assert memory_utils.gb_per_weight(16.0) == 4.0
    assert memory_utils.gb_per_weight(32.0) == 4.0
    assert memory_utils.gb_per_weight(128.0) == 4.0


def test_gb_per_weight_scales_down_on_small_hosts():
    """A 12 GB tier runs 3B/1B models, so a weight unit costs less than an 8B one."""
    small = memory_utils.gb_per_weight(11.4)
    assert small < 4.0
    assert small == pytest.approx(4.0 * 11.4 / 16.0, abs=1e-6)


def test_gb_per_weight_falls_back_when_total_unknown():
    for unknown in (None, 0, -1):
        with patch.object(memory_utils, "get_host_memory_snapshot", return_value={"ok": False}):
            assert memory_utils.gb_per_weight(unknown) == 4.0


def test_12gb_host_can_run_heavy_modes():
    """Regression: map_reduce/tree_of_thought were blocked outright on 12 GB."""
    snap = {"ok": True, "total_gb": 11.4, "used_gb": 2.1, "free_gb": 9.3}
    with patch.object(memory_utils, "get_host_memory_snapshot", return_value=snap), \
         patch.object(memory_utils, "mode_memory_weight_scale", return_value=1.0):
        for mode in ("map_reduce", "tree_of_thought", "speculative", "critic_debate"):
            ok, err = memory_utils.check_mode_memory_ok(mode)
            assert ok is True, f"{mode} blocked on a 12 GB host: {err}"


def test_check_mode_memory_ok_blocks_when_low():
    with patch.object(memory_utils, "get_available_memory_gb", return_value=6.0), \
         patch.object(memory_utils, "required_memory_gb", return_value=12.0):
        ok, err = memory_utils.check_mode_memory_ok("map_reduce")
    assert ok is False
    assert "insufficient host memory" in err


def test_check_mode_memory_ok_passes_when_sufficient():
    with patch.object(memory_utils, "get_available_memory_gb", return_value=32.0), \
         patch.object(memory_utils, "required_memory_gb", return_value=12.0):
        ok, err = memory_utils.check_mode_memory_ok("map_reduce")
    assert ok is True
    assert err is None
