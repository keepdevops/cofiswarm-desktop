"""Continuation must use an assistant prefill, not string concatenation.

speculative feeds each accepted block back so the model continues the answer.
Appending that text to the USER message does not do this: a chat endpoint reads
a user turn ending mid-answer and responds by restarting from the top. Live, it
emitted the same opening nine times in one 4009-char response.

The fix sends the partial answer as a trailing assistant message. llama.cpp then
replays that prefill before its continuation, fused into the first SSE chunk, so
the backend also has to strip the echo — while still working against a server
that does not echo.
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from typing import AsyncIterator, Sequence

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))

from backends.base import GenerateRequest, HealthStatus, InferenceBackend, TokenChunk  # noqa: E402
from orchestration.manager import AgentConfig  # noqa: E402
from orchestration.modes.base import ModeContext  # noqa: E402
from orchestration.modes.speculative import SpeculativeMode  # noqa: E402
from orchestration.orchestrate.backend import _PrefillStripper  # noqa: E402

PREFILL = "A thread-safe LRU cache works by"


# ---------------------------------------------------------------------------
# _PrefillStripper
# ---------------------------------------------------------------------------

def _strip(prefill: str, chunks: list[str]) -> str:
    s = _PrefillStripper(prefill)
    return "".join(s.feed(c) for c in chunks)


def test_strips_echo_fused_into_first_chunk():
    """llama.cpp's actual shape: prefill and first new token arrive together."""
    out = _strip(PREFILL, ["A thread-safe LRU cache works by ensuring", " that"])
    assert out == " ensuring that"


def test_strips_echo_split_across_chunks():
    out = _strip(PREFILL, ["A thread-safe ", "LRU cache works by", " ensuring"])
    assert out == " ensuring"


def test_passes_through_when_server_does_not_echo():
    """A non-echoing backend must lose nothing — the buffer is released on divergence."""
    out = _strip(PREFILL, ["ensuring", " that", " more"])
    assert out == "ensuring that more"


def test_no_prefill_is_a_passthrough():
    assert _strip("", ["hello", " world"]) == "hello world"


def test_stream_ending_inside_the_echo_emits_nothing():
    assert _strip(PREFILL, ["A thread-safe "]) == ""
    assert _strip(PREFILL, [PREFILL]) == ""


# ---------------------------------------------------------------------------
# speculative uses the prefill field
# ---------------------------------------------------------------------------

class _Recorder(InferenceBackend):
    backend_id = "rec"

    def __init__(self) -> None:
        self.requests: list[GenerateRequest] = []

    async def generate_stream(self, req: GenerateRequest) -> AsyncIterator[TokenChunk]:
        self.requests.append(req)
        yield TokenChunk(text="continuation text that is long enough to count " * 4)
        yield TokenChunk(text="", done=True)

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        return [[0.0] * 4 for _ in texts]

    async def health(self) -> HealthStatus:
        return HealthStatus(ok=True)


def _agent(agent_id: str) -> AgentConfig:
    return AgentConfig(
        agent_id=agent_id, name=agent_id, model="fake",
        system_prompt=f"you are {agent_id}", context=2048, max_tokens=256,
        engine="rec",
    )


def _run_speculative():
    backends = {"draft": _Recorder(), "verify": _Recorder()}
    ctx = ModeContext(
        swarm={a: _agent(a) for a in ("draft", "verify")},
        backends=backends,
        agents=["draft", "verify"],
        params={"drafter": "draft", "verifier": "verify", "block_size": 32},
        request_id="prefill-test",
    )

    async def go():
        return [ev async for ev in SpeculativeMode().execute(ctx, "the question")]

    return asyncio.run(go()), backends


def test_speculative_carries_context_as_prefill_not_in_the_prompt():
    _, backends = _run_speculative()
    for name, backend in backends.items():
        assert backend.requests, f"{name} never called"
        later = backend.requests[1:]
        assert later, f"{name} only ran one block; carry-over never exercised"
        for req in later:
            assert req.prefill, (
                f"{name}: continuation was not passed as prefill — the model will "
                f"restart the answer instead of continuing it"
            )
            assert req.prefill not in req.prompt, (
                f"{name}: carried text is ALSO concatenated into the user prompt; "
                f"that is the bug the prefill field replaces"
            )


def test_speculative_prompt_stays_constant_across_blocks():
    """Only the prefill grows; the user turn is the question, once."""
    _, backends = _run_speculative()
    for name, backend in backends.items():
        prompts = {r.prompt for r in backend.requests}
        assert len(prompts) == 1, (
            f"{name}: user prompt changed between blocks ({len(prompts)} variants) — "
            f"carried text is leaking into it"
        )
