"""Shared utilities for orchestration modes."""
from __future__ import annotations

import logging
import os

logger = logging.getLogger(__name__)

# Conservative chars-per-token. Deliberately low, and for the same reason as
# rag/chunker.py: measured against a real tokenizer the ratio ranges from ~6 on
# English prose down to ~1.9 on the ASCII box diagrams agents are prompted to
# emit. A generous average would let a diagram-heavy set of findings blow the
# context and get the whole request rejected with HTTP 400, losing the synthesis
# entirely; underestimating only leaves some context unused.
#
# Not exact like the RAG path: each agent may run a different chat model with a
# different tokenizer, so there is no single /tokenize to consult here.
CHARS_PER_TOKEN = 2.5

# Tokens held back for prompt scaffolding we do not measure exactly (chat
# template wrappers, BOS/EOS, tag overhead).
_SAFETY_TOKENS = 64


def estimate_tokens(text: str) -> int:
    """Rough token count. No tokenizer here — the backends are HTTP endpoints."""
    return int(len(text) / CHARS_PER_TOKEN) + 1


def prompt_budget(context: int, max_tokens: int) -> int:
    """Tokens a prompt may occupy for an agent with CONTEXT and MAX_TOKENS.

    llama.cpp rejects the whole request when the prompt exceeds the slot's
    context — HTTP 400 exceed_context_size_error — so this has to be a real
    budget, not a hint. Note the per-slot context IS `context`: the proxy passes
    `-c context * parallel` and llama.cpp divides it across slots.

    Generation is capped at half the context however large max_tokens is. Rosters
    exist where max_tokens == context (tester: 1024/1024), which would otherwise
    leave zero room for a prompt and make every request fail.

    MATRIX_SYNTHESIS_MAX_PROMPT_TOKENS overrides the derived value, matching
    cpp_core/src/synthesis_budget.cpp (same name, same [256, 262144] clamp) and
    the knob documented in docs/CAPABILITIES.md. The C++ coordinator has honoured
    it since it grew a synthesis budget; the Python modes never did, so an
    operator lowering it for a small-context synthesizer silently had no effect
    on this side.
    """
    env = os.environ.get("MATRIX_SYNTHESIS_MAX_PROMPT_TOKENS")
    if env:
        try:
            v = int(env)
        except ValueError:
            logger.error("MATRIX_SYNTHESIS_MAX_PROMPT_TOKENS=%r is not an int — "
                         "deriving from the agent instead", env)
        else:
            if 256 <= v <= 262144:
                return v
            logger.error("MATRIX_SYNTHESIS_MAX_PROMPT_TOKENS=%d out of range "
                         "[256, 262144] — deriving from the agent instead", v)
    return slot_budget(context, max_tokens)


def slot_budget(context: int, max_tokens: int) -> int:
    """prompt_budget from the agent's window alone, without the environment override."""
    reserve = min(max_tokens, max(1, context // 2))
    return max(0, context - reserve - _SAFETY_TOKENS)


def prompt_room(cfg, max_tokens: int, scaffold: str) -> int:
    """Tokens left for variable text once the scaffold and the agent's role fit.

    The backend prepends the agent's system prompt to every prompt, so it uses
    context even though the modes no longer write it into the prompt themselves.
    """
    used = estimate_tokens(cfg.system_prompt) + estimate_tokens(scaffold)
    return prompt_budget(cfg.context, max_tokens) - used


def render_prompt(query: str, *, rag: str = "", sections=(), task: str = "") -> str:
    """Build a mode prompt as plain labelled text; empty sections are left out.

    Plain on purpose. Pseudo-XML tags (<query>, <chunk>, ...) in a user message are
    read as a format to imitate: small models answered "<response>13...</response>",
    and the tags reached the final answer. Budget a prompt by rendering it with " "
    for each section, so the labels are counted.
    """
    parts = [query, *(f"{label}:\n{text}" for label, text in sections if text)]
    if task:
        parts.append(task)
    return rag + "\n\n".join(parts)


def clamp_text(text: str, budget_tokens: int, *, keep: str = "head",
               marker: str = "…[truncated]") -> str:
    """Trim one field to BUDGET_TOKENS.

    keep="tail" retains the END of the text, for fields where the most recent
    content matters most — a growing generation being fed back as context, or an
    accumulated reasoning prefix. keep="head" retains the beginning, which is
    right for a proposal or a candidate answer.
    """
    if budget_tokens <= 0:
        return ""
    if estimate_tokens(text) <= budget_tokens:
        return text
    room = max(0, int(budget_tokens * CHARS_PER_TOKEN) - len(marker))
    if not room:
        return ""
    logger.info("clamp_text: %d -> %d chars (keep=%s)", len(text), room, keep)
    return marker + text[-room:] if keep == "tail" else text[:room] + marker


def fit_sections(sections: list[str], budget_tokens: int,
                 *, marker: str = "\n…[truncated]") -> list[str]:
    """Trim SECTIONS so their combined estimate fits BUDGET_TOKENS.

    Fair-share with give-back: sections under their share are kept whole and
    their unused allowance is redistributed, so one long section is trimmed
    rather than every section being cut to the same length.
    """
    if budget_tokens <= 0:
        # One slot per section, since callers unpack the result by position.
        return [""] * len(sections)
    if not sections:
        return []
    if sum(estimate_tokens(s) for s in sections) <= budget_tokens:
        return list(sections)

    remaining = budget_tokens
    pending = list(range(len(sections)))
    allowance: dict[int, int] = {}
    while pending:
        share = remaining // len(pending)
        if share <= 0:
            for i in pending:
                allowance[i] = 0
            break
        under = [i for i in pending if estimate_tokens(sections[i]) <= share]
        if not under:
            for i in pending:
                allowance[i] = share
            break
        for i in under:
            allowance[i] = estimate_tokens(sections[i])
            remaining -= allowance[i]
        pending = [i for i in pending if i not in set(under)]

    out: list[str] = []
    for i, text in enumerate(sections):
        allowed = allowance.get(i, 0)
        if estimate_tokens(text) <= allowed:
            out.append(text)
            continue
        keep = max(0, int(allowed * CHARS_PER_TOKEN) - len(marker))
        logger.info("fit_sections: section %d trimmed %d -> %d chars",
                    i, len(text), keep)
        out.append(text[:keep] + marker if keep else "")
    return out


def rag_xml(chunks: list) -> str:
    """Format pre-retrieved RAG chunks as an XML block for prompt injection."""
    if not chunks:
        return ""
    parts = [
        f"<chunk path={c.get('source_path', '?')!r} distance={c.get('distance', 0):.4f}>\n"
        f"{c.get('content', '')}\n</chunk>"
        for c in chunks
    ]
    return "<retrieved>\n" + "\n".join(parts) + "\n</retrieved>\n"


def recalled_block(params: dict) -> str:
    """What a mode puts in front of its prompt: the lessons block, then the RAG block.

    Both come from orchestrate/recall.py, sized together to the agents that get them.
    """
    lessons = params.get("lessons_context") or ""
    return (lessons if isinstance(lessons, str) else "") + rag_xml(params.get("rag_context") or [])
