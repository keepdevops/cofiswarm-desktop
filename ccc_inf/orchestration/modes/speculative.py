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
from ._helpers import clamp_text, estimate_tokens, prompt_room, rag_xml, render_prompt
from ._helpers.roles import pick_roles

logger = logging.getLogger(__name__)


def _common_prefix_len(a: str, b: str) -> int:
    """Length of the longest shared prefix — how much of the draft survived."""
    n = min(len(a), len(b))
    i = 0
    while i < n and a[i] == b[i]:
        i += 1
    return i


class SpeculativeMode(OrchestrationMode):
    mode_id = "speculative"

    async def execute(self, ctx: ModeContext, query: str) -> AsyncIterator[Event]:
        drafter_id, verifier_id = pick_roles(ctx, self.mode_id, "drafter", "verifier")

        drafter_cfg = ctx.agent(drafter_id)
        verifier_cfg = ctx.agent(verifier_id)
        drafter = ctx.backend_for(drafter_id)
        verifier = ctx.backend_for(verifier_id)

        block_size = int(ctx.params.get("block_size", 32))
        rag_block = rag_xml(ctx.params.get("rag_context") or [])
        prompt = render_prompt(query, rag=rag_block)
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
        room = min(prompt_room(drafter_cfg, block_size, prompt),
                   prompt_room(verifier_cfg, max_total, prompt))
        if room <= 0:
            logger.error("speculative: no prompt room (drafter %s context=%d, "
                         "verifier %s context=%d) — emitting without carry-over",
                         drafter_id, drafter_cfg.context, verifier_id, verifier_cfg.context)

        def carried() -> str:
            return clamp_text("".join(emitted), room, keep="tail")

        # Running totals for the acceptance rate reported on the result event.
        drafted_total = 0
        agreed_total = 0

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

            if not draft and emitted:
                break  # the drafter has nothing to add to the answer so far
            if not draft:
                # Common with a reasoning model, whose whole block can be thinking.
                # The verifier generates on its own, so the run can still answer.
                logger.warning("speculative: drafter %s produced no text — the "
                               "verifier %s answers alone", drafter_id, verifier_id)

            draft_text = "".join(draft)
            # Verifier re-generates from the same prefix; on divergence, accept verifier.
            #
            # Its budget is block_size, not the draft's length: the verifier decides
            # the answer, and a two-character draft ("11") must not cap it at one
            # token. It is also capped at the generation room the verifier's context
            # still has, because a request for more tokens than the model can hold
            # is rejected outright.
            carry = carried()
            gen_room = (verifier_cfg.context - estimate_tokens(verifier_cfg.system_prompt)
                        - estimate_tokens(prompt + carry) - 64)
            verify_max = max(1, min(block_size, gen_room))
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
                    if estimate_tokens("".join(verified)) >= verify_max:
                        break
            except Exception as exc:
                logger.error("speculative verifier failed: %s", exc)
                yield Event(kind="error", agent_id=verifier_id, text=str(exc))
                return

            v_text = "".join(verified)
            if not v_text and emitted:
                break  # the verifier considers the answer complete
            if not v_text:
                # No verification happened. Emitting the draft anyway would ship
                # unverified small-model output while still reporting the block as
                # verified, which is worse than stopping — the whole point of the
                # mode is that the large model vouches for what is emitted.
                logger.error("speculative: verifier %s returned nothing for a "
                             "%d-char draft — stopping rather than emitting "
                             "unverified text", verifier_id, len(draft_text))
                yield Event(kind="error", agent_id=verifier_id,
                            text="verifier returned no output")
                break

            # THE comparison this mode is named for. The verifier re-generates
            # from the same prefix; wherever the two agree, the draft was right
            # and the cheap model did the work. At the first divergence the
            # verifier's text wins and the rest of the draft is discarded — the
            # standard accept-longest-agreeing-prefix-then-correct rule.
            #
            # Compared on characters, not tokens: these backends are HTTP
            # endpoints returning text, so token ids are not observable. It
            # under-reports agreement slightly when a shared token straddles the
            # divergence, which is the right direction to be wrong in.
            agreed = _common_prefix_len(draft_text, v_text)
            full_match = agreed == len(draft_text) == len(v_text)
            drafted_total += len(draft_text)
            agreed_total += agreed

            emitted.append(v_text)
            yield Event(kind="token", agent_id=verifier_id, text=v_text,
                        meta={"draft_match": full_match,
                              "agreed_chars": agreed,
                              "drafted_chars": len(draft_text),
                              "acceptance": round(agreed / max(1, len(draft_text)), 3)})
            if estimate_tokens(v_text) < block_size:
                break  # short response — model is done

        yield Event(kind="agent_end", agent_id=drafter_id)
        yield Event(kind="agent_end", agent_id=verifier_id)
        # Acceptance is the mode's own cost/benefit readout: it costs two model
        # calls per block, and only pays when the drafter is usually right. Near
        # zero means the drafter is being ignored and one verifier call would
        # produce the same answer for half the work.
        acceptance = round(agreed_total / max(1, drafted_total), 3)
        logger.info("speculative: %s/%s accepted %d/%d drafted chars (%.1f%%)",
                    drafter_id, verifier_id, agreed_total, drafted_total,
                    100 * acceptance)
        yield Event(
            kind="result",
            text="".join(emitted),
            meta={"mode": "speculative", "drafter": drafter_id,
                  "verifier": verifier_id, "acceptance": acceptance,
                  "agreed_chars": agreed_total, "drafted_chars": drafted_total},
        )
