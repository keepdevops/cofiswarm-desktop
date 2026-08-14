"""Speculative consensus — small drafter generates, large verifier confirms.

The drafter (typically a fast local MLX model) emits a block of tokens; the
verifier (typically a remote vLLM model) re-scores them in a single pass.
This is a coarse-grained Python implementation: when a token diverges, we
accept the verifier's correction and continue.
"""
from __future__ import annotations

import logging
from typing import AsyncIterator

from backends.base import GenerateRequest
from .base import Event, ModeContext, OrchestrationMode
from ._helpers import clamp_text, estimate_tokens, prompt_budget, rag_xml

logger = logging.getLogger(__name__)


class SpeculativeMode(OrchestrationMode):
    mode_id = "speculative"

    async def execute(self, ctx: ModeContext, query: str) -> AsyncIterator[Event]:
        drafter_id = ctx.params.get("drafter")
        verifier_id = ctx.params.get("verifier")
        if not drafter_id or not verifier_id:
            logger.error("speculative: missing drafter/verifier in params (got %s)",
                         ctx.params)
            raise ValueError("speculative: drafter and verifier required in params")

        drafter_cfg = ctx.agent(drafter_id)
        verifier_cfg = ctx.agent(verifier_id)
        drafter = ctx.backend_for(drafter_id)
        verifier = ctx.backend_for(verifier_id)

        block_size = int(ctx.params.get("block_size", 32))
        rag_block = rag_xml(ctx.params.get("rag_context") or [])
        prompt = f"<system>{verifier_cfg.system_prompt}</system>\n{rag_block}<query>{query}</query>"
        emitted: list[str] = []
        max_total = verifier_cfg.max_tokens

        # Every loop-control comparison below used len() — CHARACTERS — against a
        # value in TOKENS, so none of them measured what they claimed:
        #   * the outer loop ended when emitted CHARS reached max_TOKENS, cutting
        #     the answer off at roughly a third of the intended length;
        #   * the draft break fired after block_size CHARS (~8 tokens, not 32);
        #   * the verifier was asked for max_tokens=len(draft_text), a character
        #     count passed as a token budget, overshooting several-fold.
        # estimate_tokens() puts both sides of each comparison in tokens.
        #
        # The prompt also grows by every accepted block with no context check.
        # Both agents see it, so budget against whichever has less room, and keep
        # the TAIL — continuation depends on the most recent text.
        room = min(prompt_budget(drafter_cfg.context, block_size),
                   prompt_budget(verifier_cfg.context, max_total)) - estimate_tokens(prompt)
        if room <= 0:
            logger.error("speculative: no prompt room (drafter %s context=%d, "
                         "verifier %s context=%d) — emitting without carry-over",
                         drafter_id, drafter_cfg.context, verifier_id, verifier_cfg.context)

        def carried() -> str:
            return clamp_text("".join(emitted), room, keep="tail")

        yield Event(kind="agent_start", agent_id=drafter_id, meta={"role": "drafter"})
        yield Event(kind="agent_start", agent_id=verifier_id, meta={"role": "verifier"})

        while estimate_tokens("".join(emitted)) < max_total:
            draft: list[str] = []
            try:
                async for chunk in drafter.generate_stream(
                    GenerateRequest(
                        prompt=prompt,
                        prefill=carried(),
                        max_tokens=block_size,
                    )
                ):
                    if chunk.text:
                        draft.append(chunk.text)
                    if estimate_tokens("".join(draft)) >= block_size:
                        break
            except Exception as exc:
                logger.error("speculative drafter failed: %s", exc)
                yield Event(kind="error", agent_id=drafter_id, text=str(exc))
                return

            if not draft:
                break

            draft_text = "".join(draft)
            # Verifier re-generates from the same prefix; on divergence, accept verifier.
            #
            # Its budget is capped at block_size and at whatever generation room
            # the verifier's context still has after the prompt. The draft can
            # overrun block_size (a backend may emit a final chunk past the break,
            # or ignore max_tokens entirely), and asking for a matching number of
            # tokens then exceeds the verifier's context — a request for more
            # tokens than the model can hold is rejected outright.
            carry = carried()
            gen_room = verifier_cfg.context - estimate_tokens(prompt + carry) - 64
            verify_max = max(1, min(estimate_tokens(draft_text), block_size, gen_room))
            if gen_room < block_size:
                logger.warning("speculative: verifier %s has only %d tokens of "
                               "generation room (context=%d) — verifying a short block",
                               verifier_id, gen_room, verifier_cfg.context)
            verified: list[str] = []
            try:
                async for chunk in verifier.generate_stream(
                    GenerateRequest(
                        prompt=prompt,
                        prefill=carry,
                        max_tokens=verify_max,
                    )
                ):
                    if chunk.text:
                        verified.append(chunk.text)
                    if estimate_tokens("".join(verified)) >= estimate_tokens(draft_text):
                        break
            except Exception as exc:
                logger.error("speculative verifier failed: %s", exc)
                yield Event(kind="error", agent_id=verifier_id, text=str(exc))
                return

            v_text = "".join(verified) or draft_text
            emitted.append(v_text)
            yield Event(kind="token", agent_id=verifier_id, text=v_text,
                        meta={"draft_match": v_text == draft_text})
            if estimate_tokens(v_text) < block_size:
                break  # short response — model is done

        yield Event(kind="agent_end", agent_id=drafter_id)
        yield Event(kind="agent_end", agent_id=verifier_id)
        yield Event(
            kind="result",
            text="".join(emitted),
            meta={"mode": "speculative", "drafter": drafter_id, "verifier": verifier_id},
        )
