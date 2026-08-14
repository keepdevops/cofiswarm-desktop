"""Shared utilities for orchestration modes."""
from __future__ import annotations

import logging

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
    """
    reserve = min(max_tokens, max(1, context // 2))
    return max(0, context - reserve - _SAFETY_TOKENS)


def fit_sections(sections: list[str], budget_tokens: int,
                 *, marker: str = "\n…[truncated]") -> list[str]:
    """Trim SECTIONS so their combined estimate fits BUDGET_TOKENS.

    Fair-share with give-back: sections under their share are kept whole and
    their unused allowance is redistributed, so one long section is trimmed
    rather than every section being cut to the same length.
    """
    if not sections or budget_tokens <= 0:
        return [] if budget_tokens <= 0 else list(sections)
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
