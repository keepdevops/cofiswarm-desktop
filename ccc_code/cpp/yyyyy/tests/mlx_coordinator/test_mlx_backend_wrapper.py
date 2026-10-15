"""Coordinator HTTP backend wrapper — regression guard for PythonMlxBackend path."""
from __future__ import annotations

import asyncio
import pytest

from backends.base import GenerateRequest, InferenceBackend
from orchestration.mlx_coordinator.backend import MlxBackend


def _run_async(fn):
    """Run an async test body with asyncio.run, so no pytest-asyncio plugin is
    needed (it is not in mlx-env, and @pytest.mark.asyncio failed without it)."""
    def wrapper():
        return asyncio.run(fn())
    wrapper.__name__, wrapper.__doc__ = fn.__name__, fn.__doc__
    return wrapper


def test_mlx_backend_is_inference_backend():
    assert issubclass(MlxBackend, InferenceBackend)


def test_mlx_backend_id():
    b = MlxBackend(port=8081, agent_id="test")
    assert b.backend_id == "mlx"


@_run_async
async def test_mlx_backend_build_messages_merges_system():
    b = MlxBackend(port=8081, agent_id="test", system_prompt="SYS")
    msgs = b._build_messages("hello")
    assert len(msgs) == 1
    assert msgs[0]["role"] == "user"
    assert "SYS" in msgs[0]["content"]
    assert "hello" in msgs[0]["content"]
