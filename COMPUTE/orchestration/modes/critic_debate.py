"""Critic/debate — a Generator proposes, a Critic reviews, repeat until SHIP or limit."""
from __future__ import annotations

import logging
from typing import AsyncIterator

from backends.base import GenerateRequest
from .base import Event, ModeContext, OrchestrationMode
from ._helpers import clamp_text, fit_sections, prompt_room, rag_xml, render_prompt
from ._helpers.roles import pick_roles
from ._helpers.verdict import is_ship

logger = logging.getLogger(__name__)

_ATTEMPT = "Your previous answer"
_CRITIQUE = "Critique of that answer"
_REWRITE_TASK = "Write an improved answer that addresses the critique."
_PROPOSAL = "Proposed answer"
_REVIEW_TASK = ("Reply with the single word SHIP and nothing else if acceptable, "
                "otherwise REWRITE followed by specific critiques.")


class CriticDebateMode(OrchestrationMode):
    mode_id = "critic_debate"

    async def execute(self, ctx: ModeContext, query: str) -> AsyncIterator[Event]:
        gen_id, critic_id = pick_roles(ctx, self.mode_id, "generator", "critic")
        max_rounds = int(ctx.params.get("max_rounds", 3))

        gen_cfg = ctx.agent(gen_id)
        critic_cfg = ctx.agent(critic_id)
        gen_backend = ctx.backend_for(gen_id)
        critic_backend = ctx.backend_for(critic_id)

        rag_block = rag_xml(ctx.params.get("rag_context") or [])
        current: str = ""
        critique: str = ""
        for round_idx in range(1, max_rounds + 1):
            # Both carried fields are full agent outputs re-sent every round, so
            # the prompt grows without bound as rounds accumulate — by round 2 on
            # a small-context agent llama.cpp rejects the request outright and
            # the debate ends with nothing. Fair-share them across the room the
            # generator actually has.
            gen_scaffold = render_prompt(query, rag=rag_block, task=_REWRITE_TASK,
                                         sections=[(_ATTEMPT, " "), (_CRITIQUE, " ")])
            gen_room = prompt_room(gen_cfg, gen_cfg.max_tokens, gen_scaffold)
            kept_attempt, kept_critique = fit_sections([current, critique], gen_room)
            if gen_room <= 0:
                logger.error("critic_debate: generator %s has no prompt room "
                             "(context=%d max_tokens=%d) — round %d sends query only",
                             gen_id, gen_cfg.context, gen_cfg.max_tokens, round_idx)
            gen_prompt = render_prompt(
                query, rag=rag_block, task=_REWRITE_TASK if kept_attempt else "",
                sections=[(_ATTEMPT, kept_attempt), (_CRITIQUE, kept_critique)])
            yield Event(kind="agent_start", agent_id=gen_id,
                        meta={"role": "generator", "round": round_idx})
            buf: list[str] = []
            try:
                async for c in gen_backend.generate_stream(
                    GenerateRequest(prompt=gen_prompt, max_tokens=gen_cfg.max_tokens)
                ):
                    if c.text:
                        buf.append(c.text)
                        yield Event(kind="token", agent_id=gen_id, text=c.text)
            except Exception as exc:
                logger.error("critic_debate: generator %s failed: %s", gen_id, exc)
                yield Event(kind="error", agent_id=gen_id, text=str(exc))
                return
            current = "".join(buf)
            yield Event(kind="agent_end", agent_id=gen_id)

            # The critic sees the whole proposal, which is bounded only by the
            # generator's max_tokens — routinely larger than a small critic's
            # context. Keep the head: a proposal is judged from its opening.
            critic_scaffold = render_prompt(query, rag=rag_block, task=_REVIEW_TASK,
                                            sections=[(_PROPOSAL, " ")])
            critic_room = prompt_room(critic_cfg, critic_cfg.max_tokens, critic_scaffold)
            if critic_room <= 0:
                logger.error("critic_debate: critic %s has no prompt room "
                             "(context=%d max_tokens=%d)",
                             critic_id, critic_cfg.context, critic_cfg.max_tokens)
            critic_prompt = render_prompt(
                query, rag=rag_block, task=_REVIEW_TASK,
                sections=[(_PROPOSAL, clamp_text(current, critic_room))])
            yield Event(kind="agent_start", agent_id=critic_id,
                        meta={"role": "critic", "round": round_idx})
            cbuf: list[str] = []
            try:
                async for c in critic_backend.generate_stream(
                    GenerateRequest(prompt=critic_prompt, max_tokens=critic_cfg.max_tokens)
                ):
                    if c.text:
                        cbuf.append(c.text)
                        yield Event(kind="token", agent_id=critic_id, text=c.text)
            except Exception as exc:
                logger.error("critic_debate: critic %s failed: %s", critic_id, exc)
                yield Event(kind="error", agent_id=critic_id, text=str(exc))
                return
            critique = "".join(cbuf)
            yield Event(kind="agent_end", agent_id=critic_id)

            if is_ship(critique):
                yield Event(
                    kind="result",
                    text=current,
                    meta={"mode": "critic_debate", "rounds": round_idx, "verdict": "SHIP"},
                )
                return

        yield Event(
            kind="result",
            text=current,
            meta={"mode": "critic_debate", "rounds": max_rounds, "verdict": "MAX_ROUNDS"},
        )
