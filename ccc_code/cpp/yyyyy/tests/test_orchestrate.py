"""Tests for /api/orchestrate and /api/orchestrate/stream handlers."""
from __future__ import annotations

import asyncio
import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from aiohttp.test_utils import AioHTTPTestCase, unittest_run_loop

from backends.base import TokenChunk
from orchestration.manager import AgentConfig
from orchestration.orchestrate.backend import MlxBackend
from orchestration.orchestrate.service_orchestrate import _fetch_rag_chunks


def _run_async(fn):
    """Run an async test body with asyncio.run, so no pytest-asyncio plugin is
    needed (it is not in mlx-env, and @pytest.mark.asyncio failed without it)."""
    def wrapper():
        return asyncio.run(fn())
    wrapper.__name__, wrapper.__doc__ = fn.__name__, fn.__doc__
    return wrapper


@pytest.fixture(autouse=True)
def _orchestrate_memory_guard_pass():
    with patch(
        "orchestration.orchestrate.service_orchestrate.check_mode_memory_ok",
        return_value=(True, None),
    ):
        yield


async def _token_stream(*tokens):
    for t in tokens:
        yield TokenChunk(text=t)
    yield TokenChunk(text="", done=True)


def _mock_backend(*tokens):
    b = MagicMock(spec=MlxBackend)
    # side_effect, not return_value: return_value hands EVERY call the same
    # generator object, so it is exhausted after the first and every later call
    # yields nothing. Modes that call a backend more than once — speculative
    # drafts then verifies, critic_debate alternates, tree_of_thought scores each
    # branch — then silently tested a no-output backend. It masked a real bug:
    # speculative used to fall back to `or draft_text` and emit the unverified
    # draft, so this test passed only because of that fallback.
    b.generate_stream = MagicMock(side_effect=lambda *a, **k: _token_stream(*tokens))
    b.health = AsyncMock(return_value=MagicMock(ok=True, detail="ok"))
    b.close = AsyncMock()
    return b


def _make_agent(agent_id: str) -> AgentConfig:
    return AgentConfig(
        agent_id=agent_id,
        name=agent_id,
        model="/models/test",
        system_prompt=f"You are {agent_id}.",
        context=4096,
        max_tokens=64,
        engine="mlx",
        coordinator="mlx",
        port=8083,
    )


def _make_orchestrate_app(tokens=("ok",)):
    from orchestration.orchestrate.sidecar import make_sidecar_app

    app = make_sidecar_app()
    agents = {
        "worker": _make_agent("worker"),
        "synth": _make_agent("synth"),
        "drafter": _make_agent("drafter"),
        "verifier": _make_agent("verifier"),
        "gen": _make_agent("gen"),
        "critic": _make_agent("critic"),
        "generator": _make_agent("generator"),
        "scorer": _make_agent("scorer"),
    }
    backend = _mock_backend(*tokens)
    backends = {"mlx": backend}

    async def _startup(a):
        # The orchestrate routes (register_orchestrate_routes) read only
        # app["swarm"] + app["backends"]; sessions/active_mode were artifacts of
        # the retired full coordinator (service.make_app) and aren't used here.
        a["swarm"] = agents
        a["backends"] = backends

    app.on_startup.clear()
    app.on_startup.append(_startup)
    return app, backend


# ---------------------------------------------------------------------------
# _fetch_rag_chunks
# ---------------------------------------------------------------------------

@_run_async
async def test_fetch_rag_chunks_returns_chunks_on_200():
    mock_resp = AsyncMock()
    mock_resp.status = 200
    mock_resp.json = AsyncMock(return_value={"chunks": [{"content": "hit"}]})
    mock_resp.__aenter__ = AsyncMock(return_value=mock_resp)
    mock_resp.__aexit__ = AsyncMock(return_value=False)

    mock_session = AsyncMock()
    mock_session.post = MagicMock(return_value=mock_resp)
    mock_session.__aenter__ = AsyncMock(return_value=mock_session)
    mock_session.__aexit__ = AsyncMock(return_value=False)

    with patch("orchestration.orchestrate.service_orchestrate.aiohttp.ClientSession",
               return_value=mock_session):
        chunks = await _fetch_rag_chunks("query", k=2)
    assert chunks == [{"content": "hit"}]


@_run_async
async def test_fetch_rag_chunks_returns_empty_on_http_error():
    mock_resp = AsyncMock()
    mock_resp.status = 503
    mock_resp.__aenter__ = AsyncMock(return_value=mock_resp)
    mock_resp.__aexit__ = AsyncMock(return_value=False)

    mock_session = AsyncMock()
    mock_session.post = MagicMock(return_value=mock_resp)
    mock_session.__aenter__ = AsyncMock(return_value=mock_session)
    mock_session.__aexit__ = AsyncMock(return_value=False)

    with patch("orchestration.orchestrate.service_orchestrate.aiohttp.ClientSession",
               return_value=mock_session):
        chunks = await _fetch_rag_chunks("query")
    assert chunks == []


@_run_async
async def test_fetch_rag_chunks_returns_empty_on_network_error():
    with patch("orchestration.orchestrate.service_orchestrate.aiohttp.ClientSession",
               side_effect=OSError("connection refused")):
        chunks = await _fetch_rag_chunks("query")
    assert chunks == []


# ---------------------------------------------------------------------------
# POST /api/orchestrate (blocking)
# ---------------------------------------------------------------------------

class TestOrchestrateEndpoint(AioHTTPTestCase):
    async def get_application(self):
        app, self._backend = _make_orchestrate_app(tokens=["merged"])
        return app

    @unittest_run_loop
    async def test_orchestrate_map_reduce_returns_result(self):
        resp = await self.client.post(
            "/api/orchestrate",
            json={
                "mode": "map_reduce",
                "prompt": "summarize",
                "params": {
                    "chunks": ["part one", "part two"],
                    "synthesizer": "synth",
                },
            },
        )
        assert resp.status == 200
        data = await resp.json()
        assert data["mode"] == "map_reduce"
        assert "result" in data
        assert data["meta"]["synthesizer"] == "synth"

    @unittest_run_loop
    async def test_orchestrate_missing_mode_returns_400(self):
        resp = await self.client.post("/api/orchestrate", json={"prompt": "hi"})
        assert resp.status == 400

    @unittest_run_loop
    async def test_orchestrate_missing_prompt_returns_400(self):
        resp = await self.client.post("/api/orchestrate", json={"mode": "map_reduce"})
        assert resp.status == 400

    @unittest_run_loop
    async def test_orchestrate_unknown_mode_returns_400(self):
        resp = await self.client.post(
            "/api/orchestrate",
            json={"mode": "flat", "prompt": "hi"},
        )
        assert resp.status == 400

    @unittest_run_loop
    async def test_orchestrate_memory_guard_returns_503(self):
        with patch(
            "orchestration.orchestrate.service_orchestrate.check_mode_memory_ok",
            return_value=(False, "insufficient host memory"),
        ):
            resp = await self.client.post(
                "/api/orchestrate",
                json={"mode": "map_reduce", "prompt": "hi", "params": {"chunks": ["a"]}},
            )
        assert resp.status == 503

    @unittest_run_loop
    async def test_orchestrate_bad_json_returns_400(self):
        resp = await self.client.post(
            "/api/orchestrate",
            data="not-json",
            headers={"Content-Type": "application/json"},
        )
        assert resp.status == 400

    @unittest_run_loop
    async def test_orchestrate_critic_debate(self):
        self._backend.generate_stream = MagicMock(
            side_effect=[
                _token_stream("answer"),
                _token_stream("SHIP ok"),
            ]
        )
        resp = await self.client.post(
            "/api/orchestrate",
            json={
                "mode": "critic_debate",
                "prompt": "design api",
                "params": {"generator": "gen", "critic": "critic"},
            },
        )
        assert resp.status == 200
        data = await resp.json()
        assert data["meta"]["verdict"] == "SHIP"

    @unittest_run_loop
    async def test_orchestrate_injects_rag_when_use_rag(self):
        rag_chunks = [{"source_path": "d.md", "distance": 0.2, "content": "doc"}]
        with patch(
            "orchestration.orchestrate.service_orchestrate._fetch_rag_chunks",
            new=AsyncMock(return_value=rag_chunks),
        ):
            resp = await self.client.post(
                "/api/orchestrate",
                json={
                    "mode": "map_reduce",
                    "prompt": "q",
                    "use_rag": True,
                    "params": {"chunks": ["c1"], "synthesizer": "synth"},
                },
            )
        assert resp.status == 200
        data = await resp.json()
        assert data["meta"].get("rag_chunks") == rag_chunks


# ---------------------------------------------------------------------------
# POST /api/orchestrate/stream (SSE)
# ---------------------------------------------------------------------------

class TestOrchestrateStreamEndpoint(AioHTTPTestCase):
    async def get_application(self):
        app, self._backend = _make_orchestrate_app(tokens=["tok"])
        return app

    @unittest_run_loop
    async def test_stream_returns_event_stream(self):
        resp = await self.client.post(
            "/api/orchestrate/stream",
            json={
                "mode": "speculative",
                "prompt": "hello",
                "params": {"drafter": "drafter", "verifier": "verifier", "block_size": 3},
            },
        )
        assert resp.status == 200
        assert "text/event-stream" in resp.content_type

    @unittest_run_loop
    async def test_stream_emits_token_and_done(self):
        resp = await self.client.post(
            "/api/orchestrate/stream",
            json={
                "mode": "speculative",
                "prompt": "hello",
                "params": {"drafter": "drafter", "verifier": "verifier", "block_size": 3},
            },
        )
        body = await resp.text()
        assert "event: token" in body
        assert "event: agent_start" in body
        assert "event: done" in body
        done_line = next(l for l in body.split("\n") if l.startswith("data: ") and "result" in l)
        payload = json.loads(done_line[len("data: "):])
        assert payload["mode"] == "speculative"
        assert "session_id" in payload

    @unittest_run_loop
    async def test_stream_missing_mode_returns_400(self):
        resp = await self.client.post(
            "/api/orchestrate/stream",
            json={"prompt": "hi"},
        )
        assert resp.status == 400

    @unittest_run_loop
    async def test_stream_missing_prompt_returns_400(self):
        resp = await self.client.post(
            "/api/orchestrate/stream",
            json={"mode": "map_reduce"},
        )
        assert resp.status == 400

    @unittest_run_loop
    async def test_stream_unknown_mode_returns_400(self):
        resp = await self.client.post(
            "/api/orchestrate/stream",
            json={"mode": "pipeline", "prompt": "hi"},
        )
        assert resp.status == 400

    @unittest_run_loop
    async def test_stream_done_includes_token_timings(self):
        resp = await self.client.post(
            "/api/orchestrate/stream",
            json={
                "mode": "critic_debate",
                "prompt": "q",
                "params": {"generator": "gen", "critic": "critic"},
            },
        )
        body = await resp.text()
        done_data = json.loads(
            next(l for l in body.split("\n") if l.startswith("data: ") and "timings" in l)[len("data: "):]
        )
        assert "timings" in done_data["meta"]
        for agent_id, timing in done_data["meta"]["timings"].items():
            assert "completion_tokens" in timing
            assert timing["total_ms"] == 0


# ---------------------------------------------------------------------------
# MS-142: sidecar static contract tests
# ---------------------------------------------------------------------------

def _orchestration_dir():
    """Directory of the installed orchestration package.

    Located through the imported package rather than by walking up from this
    file: these two tests used to hardcode ccc_code/cpp/yyyyy/orchestration,
    which is where the package lived BEFORE the reorg moved it to ccc_inf/.
    They then failed on a path that had not existed for some time, while
    claiming sidecar.py was missing. Asking the package where it is cannot go
    stale the next time the tree moves.
    """
    import pathlib

    import orchestration
    return pathlib.Path(orchestration.__file__).resolve().parent


def test_ms142_sidecar_module_exists():
    """MS-142: orchestration/orchestrate/sidecar.py must exist."""
    sidecar = _orchestration_dir() / "orchestrate" / "sidecar.py"
    assert sidecar.is_file(), f"MS-142: sidecar.py not found at {sidecar}"
    src = sidecar.read_text()
    assert "register_orchestrate_routes" in src, "sidecar must register orchestrate routes"
    assert "make_sidecar_app" in src, "sidecar must expose make_sidecar_app()"
    assert "mlx.core" not in src, "sidecar must not import mlx.core (no GPU dependency)"


def test_ms142_launch_starts_sidecar():
    """MS-142: launch.py must spawn the orchestrate sidecar."""
    launch = _orchestration_dir() / "lifecycle" / "launch.py"
    assert launch.is_file(), f"launch.py not found at {launch}"
    src = launch.read_text()
    assert "sidecar" in src, "launch.py must start the orchestrate sidecar"
    assert "ORCH_SIDECAR_PORT" in src, "launch.py must respect ORCH_SIDECAR_PORT"


def test_ms142_sidecar_make_app_contract():
    """MS-142: make_sidecar_app returns an aiohttp.web.Application."""
    from unittest.mock import AsyncMock, MagicMock, patch
    from aiohttp.web import Application
    from orchestration.orchestrate.sidecar import make_sidecar_app

    # The sidecar loads the DEPLOYED roster (swarm-config.json) rather than
    # constructing a SwarmFactory over ccc_config/agents/, so the two disagree
    # whenever a profile is active.
    with patch("orchestration.orchestrate.sidecar.load_deployed_swarm") as mock_load:
        mock_load.return_value = {
            "worker": MagicMock(
                port=8083, engine="mlx", server_group=None,
                system_prompt="You are a worker.", max_tokens=512,
            )
        }
        with patch("orchestration.orchestrate.sidecar.MlxBackend"):
            app = make_sidecar_app()

    assert isinstance(app, Application)
    paths = {str(r) for r in app.router.resources()}
    assert any("orchestrate" in p for p in paths), (
        "make_sidecar_app must register /api/orchestrate routes"
    )
