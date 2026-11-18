"""Speculative consensus — small drafter generates, large verifier checks.

The drafter (typically a fast local MLX model) emits a block of tokens; the
verifier (typically a remote vLLM model) is shown that block and repeats it if
it is right or writes the correction if it is not. Only the verifier's text
reaches the answer.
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


def _finished(chunk) -> bool:
    """The model ended its answer itself, rather than hitting its token limit."""
    return bool(chunk.meta) and chunk.meta.get("finish_reason") == "stop"


class SpeculativeMode(OrchestrationMode):
    mode_id = "speculative"
    # The answer is whatever the verifier writes, so it can't answer as its usual
    # self: a database agent asked for a prime number added an ER diagram.
    VERIFIER_ROLE = ("Answer the request below correctly and directly. Answer only what "
                     "was asked, then stop. Do not add topics, examples or sections it "
                     "did not ask for.")
    DRAFT_LABEL = "Draft of the next part of the answer"
    # Models approve what they are shown: asked to "check the draft", the verifier
    # repeated 4 of 6 planted wrong answers. Telling it to work the request out for
    # itself caught 5 of 6. "Never mention", because a remark about the draft would
    # become part of the answer.
    CHECK_TASK = ("The draft may be wrong. Work out the request yourself, then write the "
                  "correct text. If the draft is already correct, write it again "
                  "unchanged. Write only the final text and never mention the draft.")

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
        verifier_sends = verifier_cfg.model_copy(update={"system_prompt": self.VERIFIER_ROLE})
        room = min(prompt_room(drafter_cfg, block_size, prompt),
                   prompt_room(verifier_sends, max_total + block_size, prompt))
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
            draft_finished = False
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
                    draft_finished = draft_finished or _finished(chunk)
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
            # Its budget is block_size, not the draft's length: the verifier decides
            # the answer, and a two-character draft ("11") must not cap it at one
            # token. It is also capped at the generation room the verifier's context
            # still has, because a request for more tokens than the model can hold
            # is rejected outright.
            carry = carried()
            # An over-long prompt is refused outright, so the draft gets the room left.
            # With no draft to show there is nothing to check: the verifier just answers.
            scaffold = render_prompt(query, rag=rag_block, task=self.CHECK_TASK,
                                     sections=[(self.DRAFT_LABEL, " ")])
            draft_room = prompt_room(verifier_sends, block_size, scaffold) - estimate_tokens(carry)
            shown = clamp_text(draft_text, draft_room)
            if draft_text and estimate_tokens(shown) < estimate_tokens(draft_text):
                logger.warning("speculative: showing verifier %s %d of %d draft tokens "
                               "(context=%d)", verifier_id, estimate_tokens(shown),
                               estimate_tokens(draft_text), verifier_cfg.context)
            verify_prompt = render_prompt(
                query, rag=rag_block, sections=[(self.DRAFT_LABEL, shown)],
                task=self.CHECK_TASK) if shown else prompt
            gen_room = (verifier_cfg.context - estimate_tokens(self.VERIFIER_ROLE)
                        - estimate_tokens(verify_prompt + carry) - 64)
            verify_max = max(1, min(block_size, gen_room))
            if gen_room < block_size:
                logger.warning("speculative: verifier %s has only %d tokens of "
                               "generation room (context=%d) — verifying a short block",
                               verifier_id, gen_room, verifier_cfg.context)
            verified: list[str] = []
            verifier_finished = False
            try:
                async for chunk in verifier.generate_stream(
                    GenerateRequest(
                        prompt=verify_prompt,
                        prefill=carry,
                        max_tokens=verify_max,
                        role=self.VERIFIER_ROLE,
                    )
                ):
                    if chunk.text:
                        verified.append(chunk.text)
                    verifier_finished = verifier_finished or _finished(chunk)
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

            # THE comparison this mode is named for. A verifier that repeats the draft
            # has accepted it, and the cheap model did the work. Wherever the two
            # differ, the verifier's text wins.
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
            # Asking a model that has finished for more makes it start the answer
            # over. Repeating a draft that was cut off at the block limit is not
            # finishing, though: the rest of the answer is still to come.
            repeated_cut_draft = v_text == draft_text and not draft_finished
            if (verifier_finished and not repeated_cut_draft) or estimate_tokens(v_text) < block_size:
                break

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
