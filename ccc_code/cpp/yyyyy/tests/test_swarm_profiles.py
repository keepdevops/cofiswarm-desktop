"""Linux never offers MLX as a selectable stack engine."""
from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "ccc_scripts"))
import swarm_profiles  # noqa: E402
import build_swarm_config  # noqa: E402


def test_linux_selectable_engines_exclude_mlx():
    with patch.object(swarm_profiles.sys, "platform", "linux"):
        assert swarm_profiles.selectable_engines() == ("llama", "vllm")
        assert "mlx" not in swarm_profiles.selectable_engines()
        assert swarm_profiles.mlx_available() is False
        assert swarm_profiles.mlx_unavailable_reason("mlx")
        assert swarm_profiles.mlx_unavailable_reason("llama") is None


def test_darwin_selectable_engines_include_mlx():
    with patch.object(swarm_profiles.sys, "platform", "darwin"):
        assert swarm_profiles.selectable_engines() == ("llama", "vllm", "mlx")
        assert swarm_profiles.mlx_available() is True
        assert swarm_profiles.mlx_unavailable_reason("mlx") is None


def test_resolve_engine_rejects_mlx_on_linux(tmp_path: Path):
    with patch.object(swarm_profiles.sys, "platform", "linux"):
        name, why = swarm_profiles.resolve_engine(tmp_path, "mlx")
    assert name is None
    assert "Apple Silicon" in why or "Linux" in why


def test_build_swarm_config_engine_mlx_rejected_on_linux():
    if sys.platform != "linux":
        pytest.skip("this host is not Linux")
    with pytest.raises(SystemExit) as exc:
        build_swarm_config.main(["--engine", "mlx"])
    assert exc.value.code not in (0, None)
