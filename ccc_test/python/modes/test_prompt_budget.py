"""Every mode prompt must fit the target agent's context.

llama.cpp rejects an over-long prompt outright (HTTP 400
exceed_context_size_error) rather than truncating it, so an unbounded prompt
does not degrade — it loses the whole answer. Each of the four Python modes
carries prior output forward into its next prompt, so each grows without bound
unless it budgets: map_reduce concatenates every finding, critic_debate re-sends
the proposal and critique each round, tree_of_thought accumulates a prefix per
level, and speculative appends every accepted block.

These tests assert the invariant (prompts fit) rather than the implementation,
so they keep holding if the trimming strategy changes.
"""
from __future__ import annotations

import _paths  # noqa: E402  (ccc_test/python/_paths.py)
import asyncio
import os
import sys
from pathlib import Path
from typing import AsyncIterator, Sequence

REPO = _paths.YYYYY
sys.path.insert(0, str(REPO))

from backends.base import GenerateRequest, HealthStatus, InferenceBackend, TokenChunk  # noqa: E402
from orchestration.manager import AgentConfig  # noqa: E402
from orchestration.modes._helpers import (  # noqa: E402
    clamp_text, estimate_tokens, fit_sections, prompt_budget,
)
from orchestration.modes.base import ModeContext  # noqa: E402
from orchestration.modes.critic_debate import CriticDebateMode  # noqa: E402
from orchestration.modes.map_reduce import MapReduceMode  # noqa: E402
from orchestration.modes.speculative import SpeculativeMode  # noqa: E402
from orchestration.modes.tree_of_thought import TreeOfThoughtMode  # noqa: E402

# Small enough that an unbudgeted prompt overflows immediately, which is what
# the pre-fix code did on the real roster (tester: context 1024 / max_tokens 1024).
_CONTEXT = 512
_MAX_TOKENS = 128
_VERBOSE = "This is a long agent answer that keeps going and going. " * 120


class RecordingBackend(InferenceBackend):
    """Captures every request so the test can inspect prompts after the run."""

    backend_id = "rec"

    def __init__(self, reply: str = _VERBOSE) -> None:
        self.reply = reply
        self.requests: list[GenerateRequest] = []

    async def generate_stream(self, req: GenerateRequest) -> AsyncIterator[TokenChunk]:
        self.requests.append(req)
        yield TokenChunk(text=self.reply)
        yield TokenChunk(text="", done=True)

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        return [[0.0] * 4 for _ in texts]

    async def health(self) -> HealthStatus:
        return HealthStatus(ok=True)


def _agent(agent_id: str) -> AgentConfig:
    return AgentConfig(
        agent_id=agent_id, name=agent_id, model="fake",
        system_prompt=f"you are {agent_id}",
        context=_CONTEXT, max_tokens=_MAX_TOKENS, engine="rec",
    )


def _run(mode, agents: list[str], **params):
    """Execute MODE over AGENTS with a per-agent recording backend."""
    backends = {a: RecordingBackend() for a in agents}
    ctx = ModeContext(
        swarm={a: _agent(a) for a in agents},
        backends=backends,
        agents=agents,
        params=params,
        request_id="budget-test",
    )

    async def go():
        return [ev async for ev in mode.execute(ctx, "the user question")]

    events = asyncio.run(go())
    return events, backends


def _assert_all_fit(backends: dict, label: str) -> int:
    """prompt + requested generation must fit the agent's context.

    Budgeted against req.max_tokens rather than the config's, because a mode may
    deliberately ask for less than max_tokens — tree_of_thought requests
    max_tokens//2 per branch and scoring asks for 8 — and holding back room the
    call will never use would trim the prompt for no reason.
    """
    seen = 0
    for agent_id, backend in backends.items():
        for req in backend.requests:
            seen += 1
            got = estimate_tokens(req.prompt)
            budget = prompt_budget(_CONTEXT, req.max_tokens)
            assert got <= budget, (
                f"{label}: prompt to {agent_id} is {got} tokens, over the "
                f"{budget}-token budget for context={_CONTEXT} with "
                f"max_tokens={req.max_tokens} — llama.cpp would reject this outright"
            )
            assert got + req.max_tokens <= _CONTEXT, (
                f"{label}: prompt ({got}) + generation ({req.max_tokens}) "
                f"exceeds context {_CONTEXT} for {agent_id}"
            )
    assert seen, f"{label}: no requests recorded, test proves nothing"
    return seen


def test_map_reduce_prompts_fit():
    _, backends = _run(MapReduceMode(), ["a", "b", "c"],
                       chunks=[_VERBOSE, _VERBOSE, _VERBOSE])
    _assert_all_fit(backends, "map_reduce")


def test_critic_debate_prompts_fit():
    _, backends = _run(CriticDebateMode(), ["gen", "crit"],
                       generator="gen", critic="crit", max_rounds=3)
    _assert_all_fit(backends, "critic_debate")


def test_tree_of_thought_prompts_fit():
    _, backends = _run(TreeOfThoughtMode(), ["gen", "score"],
                       generator="gen", scorer="score", depth=3, branching=2)
    _assert_all_fit(backends, "tree_of_thought")


def test_speculative_prompts_fit():
    _, backends = _run(SpeculativeMode(), ["draft", "verify"],
                       drafter="draft", verifier="verify", block_size=32)
    _assert_all_fit(backends, "speculative")


def test_speculative_max_tokens_is_tokens_not_chars():
    """The verifier's budget must be a token count, not len(draft_text).

    It used to be passed as `max_tokens=len(draft_text)` — a character count in
    a token field, overshooting several-fold — and the loop breaks compared
    len() against block_size, also in tokens.
    """
    _, backends = _run(SpeculativeMode(), ["draft", "verify"],
                       drafter="draft", verifier="verify", block_size=32)
    reqs = backends["verify"].requests
    assert reqs, "verifier was never called"
    for req in reqs:
        assert req.max_tokens <= estimate_tokens(_VERBOSE) + 1, (
            f"verifier max_tokens={req.max_tokens} looks like a character count; "
            f"{len(_VERBOSE)} chars is only {estimate_tokens(_VERBOSE)} tokens"
        )


def test_prompt_budget_survives_max_tokens_equal_context():
    """tester ships context == max_tokens; a naive subtraction leaves zero."""
    assert prompt_budget(1024, 1024) > 0


def test_prompt_budget_env_override_matches_cpp():
    """Same name, same [256, 262144] clamp as synthesis_budget.cpp."""
    key = "MATRIX_SYNTHESIS_MAX_PROMPT_TOKENS"
    prior = os.environ.get(key)
    try:
        os.environ[key] = "2048"
        assert prompt_budget(4096, 1536) == 2048
        os.environ[key] = "99"        # below the floor -> ignored
        assert prompt_budget(4096, 1536) != 99
        os.environ[key] = "nonsense"  # unparseable -> ignored, not fatal
        assert prompt_budget(4096, 1536) > 0
    finally:
        if prior is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = prior


def test_clamp_text_keeps_the_requested_end():
    text = "HEAD" + ("x" * 4000) + "TAIL"
    assert clamp_text(text, 50).startswith("HEAD")
    assert clamp_text(text, 50, keep="tail").endswith("TAIL")
    assert clamp_text(text, 0) == ""


def test_fit_sections_gives_back_unused_allowance():
    """A short section stays whole; the long one absorbs the trimming."""
    short, long = "tiny", "y" * 6000
    out = fit_sections([short, long], 200)
    assert out[0] == short
    assert sum(estimate_tokens(s) for s in out) <= 200 + 2
