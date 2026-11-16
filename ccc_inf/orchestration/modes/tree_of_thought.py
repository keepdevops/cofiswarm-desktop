"""Tree-of-thought — generate K candidate branches, score them, recurse on the best.

A scorer agent rates each branch on a 0-10 scale; branches below `prune_below`
are dropped. We descend `depth` levels, then the generator writes the answer
from the winning chain of steps (the chain itself if that call fails).
"""
from __future__ import annotations

import asyncio
import logging
import re
from typing import AsyncIterator

from backends.base import GenerateRequest
from .base import Event, ModeContext, OrchestrationMode
from ._helpers import clamp_text, prompt_room, rag_xml, render_prompt
from ._helpers.roles import pick_roles

logger = logging.getLogger(__name__)

_PRIOR = "Reasoning so far"
_CANDIDATE = "Candidate answer"
_SCORE_TASK = "Rate how well the candidate answers the request. Reply with a single number 0-10."
_ANSWER_TASK = ("Using the reasoning so far, write the final answer to the request. "
                "Give the answer itself, in the length and form the request asks for.")


class TreeOfThoughtMode(OrchestrationMode):
    mode_id = "tree_of_thought"

    async def execute(self, ctx: ModeContext, query: str) -> AsyncIterator[Event]:
        gen_id, scorer_id = pick_roles(ctx, self.mode_id, "generator", "scorer")
        depth = int(ctx.params.get("depth", 2))
        branching = int(ctx.params.get("branching", 3))
        prune_below = float(ctx.params.get("prune_below", 4.0))

        gen_cfg = ctx.agent(gen_id)
        scorer_cfg = ctx.agent(scorer_id)
        gen_backend = ctx.backend_for(gen_id)
        scorer_backend = ctx.backend_for(scorer_id)
        rag_block = rag_xml(ctx.params.get("rag_context") or [])

        # `prefix` is the winning branch so far and grows at every level, so the
        # prompt is unbounded in `depth`. Keep the TAIL: the most recent
        # reasoning is what the next step continues from.
        gen_max = gen_cfg.max_tokens // 2  # what gen_branch actually requests
        def gen_task(seed: int) -> str:
            return (f"Write one next step toward the answer. This is attempt {seed + 1} of "
                    f"{branching}, so try a different approach. Output only the step.")

        gen_scaffold = render_prompt(query, rag=rag_block, task=gen_task(branching),
                                     sections=[(_PRIOR, " ")])
        gen_room = prompt_room(gen_cfg, gen_max, gen_scaffold)
        if gen_room <= 0:
            logger.error("tot: generator %s has no prompt room (context=%d "
                         "max_tokens=%d) — prior reasoning will be dropped",
                         gen_id, gen_cfg.context, gen_max)

        async def gen_branch(prefix: str, seed: int) -> str:
            prompt = render_prompt(query, rag=rag_block, task=gen_task(seed),
                                   sections=[(_PRIOR, clamp_text(prefix, gen_room, keep="tail"))])
            buf: list[str] = []
            try:
                async for c in gen_backend.generate_stream(
                    GenerateRequest(prompt=prompt, max_tokens=gen_cfg.max_tokens // 2)
                ):
                    if c.text:
                        buf.append(c.text)
            except Exception as exc:
                logger.error("tot: gen failed: %s", exc)
                gen_errors.append(str(exc))
                return ""
            return "".join(buf)

        # Scoring asks for 8 tokens, so nearly the whole scorer context is
        # available to the candidate — budget against the REQUESTED max_tokens,
        # not the config's, or a large configured max_tokens would shrink the
        # candidate for generation room this call never uses.
        score_scaffold = render_prompt(query, rag=rag_block, task=_SCORE_TASK,
                                       sections=[(_CANDIDATE, " ")])
        score_room = prompt_room(scorer_cfg, 8, score_scaffold)
        if score_room <= 0:
            logger.error("tot: scorer %s has no prompt room (context=%d)",
                         scorer_id, scorer_cfg.context)

        async def score(text: str) -> float:
            prompt = render_prompt(query, rag=rag_block, task=_SCORE_TASK,
                                   sections=[(_CANDIDATE, clamp_text(text, score_room))])
            buf: list[str] = []
            try:
                async for c in scorer_backend.generate_stream(
                    GenerateRequest(prompt=prompt, max_tokens=8)
                ):
                    if c.text:
                        buf.append(c.text)
            except Exception as exc:
                logger.error("tot: score failed: %s", exc)
                return 0.0
            m = re.search(r"(\d+(?:\.\d+)?)", "".join(buf))
            return float(m.group(1)) if m else 0.0

        best_prefix = ""
        gen_errors: list[str] = []
        for d in range(depth):
            yield Event(kind="agent_start", agent_id=gen_id,
                        meta={"role": "generator", "depth": d})
            branches = await asyncio.gather(
                *[gen_branch(best_prefix, i) for i in range(branching)]
            )
            yield Event(kind="agent_end", agent_id=gen_id)
            if not any(branches) and gen_errors:
                # Nothing to score, and any earlier steps can't be continued.
                yield Event(kind="error", agent_id=gen_id, text=gen_errors[0])
                return

            yield Event(kind="agent_start", agent_id=scorer_id,
                        meta={"role": "scorer", "depth": d})
            scores = await asyncio.gather(*[score(f"{best_prefix}\n\n{b}" if best_prefix else b) for b in branches])
            yield Event(kind="agent_end", agent_id=scorer_id)

            # A branch that failed is empty, and must not win a tied score.
            ranked = sorted(((s, b) for s, b in zip(scores, branches) if b),
                            key=lambda p: p[0], reverse=True) or [(0.0, "")]
            kept = [(s, b) for s, b in ranked if s >= prune_below] or ranked[:1]
            top_score, top_branch = kept[0]
            yield Event(
                kind="token",
                agent_id=gen_id,
                text=top_branch,
                meta={"depth": d, "score": top_score, "pruned": len(branches) - len(kept)},
            )
            if not top_branch:
                break
            best_prefix = f"{best_prefix}\n\n{top_branch}" if best_prefix else top_branch

        # The steps are reasoning toward the answer, not the answer: a request for
        # a name got back "Step 3: Brainstorming Session". The generator answers last.
        answer = ""
        if best_prefix:
            yield Event(kind="agent_start", agent_id=gen_id, meta={"role": "answer"})
            answer = await self._answer(gen_backend, gen_cfg, query, rag_block, best_prefix)
            yield Event(kind="agent_end", agent_id=gen_id)
        yield Event(
            kind="result",
            text=answer or best_prefix,
            meta={"mode": "tree_of_thought", "depth": depth, "branching": branching},
        )

    @staticmethod
    async def _answer(backend, cfg, query: str, rag_block: str, steps: str) -> str:
        """The final answer from the chosen steps, or "" (logged) if none came back."""
        scaffold = render_prompt(query, rag=rag_block, task=_ANSWER_TASK, sections=[(_PRIOR, " ")])
        room = prompt_room(cfg, cfg.max_tokens, scaffold)
        prompt = render_prompt(query, rag=rag_block, task=_ANSWER_TASK,
                               sections=[(_PRIOR, clamp_text(steps, room, keep="tail"))])
        buf: list[str] = []
        try:
            async for c in backend.generate_stream(GenerateRequest(prompt=prompt, max_tokens=cfg.max_tokens)):
                if c.text:
                    buf.append(c.text)
        except Exception as exc:
            logger.error("tot: final answer failed, returning the reasoning steps: %s", exc)
            return ""
        answer = "".join(buf).strip()
        if not answer:
            logger.error("tot: final answer came back empty; returning the reasoning steps")
        return answer
