"""Map-reduce — split input chunks across agents, then synthesize the findings.

`chunks` in ctx.params is a list[str]; each chunk is mapped through one of the
configured worker agents (round-robin), then a synthesizer agent merges the
per-chunk outputs into a single response.
"""
from __future__ import annotations

import asyncio
import logging
from typing import AsyncIterator

from backends.base import GenerateRequest
from .base import Event, ModeContext, OrchestrationMode
from ._helpers import (
    clamp_text, estimate_tokens, fit_sections, prompt_budget, prompt_room, rag_xml,
    render_prompt,
)

logger = logging.getLogger(__name__)

_MAP_TASK = "Answer from this part of the input only."
_REDUCE_TASK = "Combine these findings into one final answer. Do not list them part by part."
_FINDINGS = "Findings from each part"


def _widest_agent(ctx: ModeContext, candidates: list[str]) -> str:
    """The candidate with the most usable prompt room, ties broken by order.

    The synthesis prompt concatenates EVERY mapped finding, so it is always the
    largest prompt the mode builds. Defaulting to `agents[-1]` picked whatever
    sorted last — `tester`, on the smallest context tier (1024) with
    max_tokens 1024 — which left no room for a prompt at all and made the reduce
    step fail with HTTP 400 on any non-trivial input.
    """
    def room(agent_id: str) -> int:
        cfg = ctx.agent(agent_id)
        return prompt_budget(cfg.context, cfg.max_tokens)
    return max(candidates, key=lambda a: (room(a), -candidates.index(a)))


class MapReduceMode(OrchestrationMode):
    mode_id = "map_reduce"

    async def execute(self, ctx: ModeContext, query: str) -> AsyncIterator[Event]:
        chunks: list[str] = list(ctx.params.get("chunks") or [])
        if not chunks:
            logger.error("map_reduce: empty chunks list (request_id=%s)", ctx.request_id)
            raise ValueError("map_reduce: 'chunks' param required")
        if not ctx.agents:
            raise ValueError("map_reduce: empty agents list")
        synthesizer = ctx.params.get("synthesizer") or _widest_agent(ctx, ctx.agents)
        workers = [a for a in ctx.agents if a != synthesizer] or ctx.agents
        rag_block = rag_xml(ctx.params.get("rag_context") or [])

        async def map_one(idx: int, chunk: str) -> tuple[int, str, str | None]:
            agent_id = workers[idx % len(workers)]
            cfg = ctx.agent(agent_id)
            backend = ctx.backend_for(agent_id)
            # The chunk is caller-supplied and arbitrarily large — budget it too,
            # not just the reduce step. A chunk bigger than the worker's context
            # fails the map, and a failed map silently shrinks the synthesis.
            label = f"Part {idx + 1} of the input"
            scaffold = render_prompt(query, rag=rag_block, sections=[(label, " ")], task=_MAP_TASK)
            room = prompt_room(cfg, cfg.max_tokens, scaffold)
            if room <= 0:
                logger.error("map_reduce: worker %s has no prompt room "
                             "(context=%d max_tokens=%d) — chunk %d dropped",
                             agent_id, cfg.context, cfg.max_tokens, idx)
            prompt = render_prompt(query, rag=rag_block, task=_MAP_TASK,
                                   sections=[(label, clamp_text(chunk, room))])
            buf: list[str] = []
            try:
                async for c in backend.generate_stream(
                    GenerateRequest(prompt=prompt, max_tokens=cfg.max_tokens)
                ):
                    if c.text:
                        buf.append(c.text)
                return idx, "".join(buf), None
            except Exception as exc:
                logger.error("map_reduce worker %s on chunk %d failed: %s",
                             agent_id, idx, exc)
                return idx, "", str(exc)

        for idx in range(len(chunks)):
            yield Event(kind="agent_start", agent_id=workers[idx % len(workers)],
                        meta={"phase": "map", "chunk": idx})

        results = await asyncio.gather(*[map_one(i, c) for i, c in enumerate(chunks)])

        mapped: list[str] = []
        for idx, text, err in results:
            if err:
                yield Event(kind="error", agent_id=workers[idx % len(workers)], text=err)
            else:
                yield Event(kind="token", agent_id=workers[idx % len(workers)],
                            text=text, meta={"phase": "map", "chunk": idx})
            mapped.append(text)

        if not any(mapped):
            logger.error("map_reduce: no worker produced a finding (request_id=%s)", ctx.request_id)
            if not any(err for _, _, err in results):
                yield Event(kind="error", agent_id=synthesizer, text="No worker produced a finding.")
            return

        synth_cfg = ctx.agent(synthesizer)
        synth_backend = ctx.backend_for(synthesizer)

        # Budget the findings against the synthesizer's context. This prompt grows
        # with the number of chunks and the verbosity of every worker, so it is
        # unbounded by construction; llama.cpp answers an over-long prompt with
        # HTTP 400 and the reduce step yields nothing at all. Trimming loses
        # detail, which is strictly better than losing the whole synthesis.
        scaffold = render_prompt(query, rag=rag_block, sections=[(_FINDINGS, " ")], task=_REDUCE_TASK)
        findings = [f"Part {i + 1}:\n{t}" for i, t in enumerate(mapped) if t]
        room = prompt_room(synth_cfg, synth_cfg.max_tokens, scaffold)
        if room <= 0:
            logger.error(
                "map_reduce: synthesizer %s has no prompt room (context=%d "
                "max_tokens=%d, scaffold=%d tokens) — findings dropped",
                synthesizer, synth_cfg.context, synth_cfg.max_tokens,
                estimate_tokens(scaffold))
        fitted = fit_sections(findings, room)
        if sum(map(estimate_tokens, fitted)) < sum(map(estimate_tokens, findings)):
            logger.warning("map_reduce: trimmed findings for %s to fit %d tokens "
                           "(context=%d)", synthesizer, room, synth_cfg.context)
        joined = "\n\n".join(f for f in fitted if f)
        synth_prompt = render_prompt(query, rag=rag_block, sections=[(_FINDINGS, joined)],
                                     task=_REDUCE_TASK)

        yield Event(kind="agent_start", agent_id=synthesizer,
                    meta={"phase": "reduce", "role": "synthesizer"})
        final: list[str] = []
        try:
            async for c in synth_backend.generate_stream(
                GenerateRequest(prompt=synth_prompt, max_tokens=synth_cfg.max_tokens)
            ):
                if c.text:
                    final.append(c.text)
                    yield Event(kind="token", agent_id=synthesizer, text=c.text)
        except Exception as exc:
            logger.error("map_reduce synth %s failed: %s", synthesizer, exc)
            yield Event(kind="error", agent_id=synthesizer, text=str(exc))
            return
        yield Event(kind="agent_end", agent_id=synthesizer)

        yield Event(
            kind="result",
            text="".join(final),
            meta={"mode": "map_reduce", "n_chunks": len(chunks),
                  "synthesizer": synthesizer},
        )
