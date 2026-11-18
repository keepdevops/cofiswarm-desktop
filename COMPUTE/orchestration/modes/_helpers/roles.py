"""Two-role agent selection shared by critic_debate, speculative and tree_of_thought.

An explicit param always wins. The Workspace bar sends generator/critic,
drafter/verifier, and generator/scorer for those three modes; a run with no
live agents (or any other caller) falls back to roster order — the first
agent, then the second (or the first again on a one-agent roster).
"""
from __future__ import annotations

import logging

logger = logging.getLogger(__name__)


def pick_roles(ctx, mode_id: str, first: str, second: str) -> tuple[str, str]:
    """Return (first_id, second_id) from ctx.params, defaulting to ctx.agents.

    Raises ValueError("<mode_id>: <first> and <second> required") when neither
    params nor the roster can supply them.
    """
    agents = list(ctx.agents or [])
    first_id = ctx.params.get(first) or (agents[0] if agents else None)
    second_id = ctx.params.get(second) or (agents[1] if len(agents) > 1 else first_id)
    if not first_id or not second_id:
        logger.error("%s: %s and %s required (params=%s agents=%s)",
                     mode_id, first, second, ctx.params, agents)
        raise ValueError(f"{mode_id}: {first} and {second} required")
    if not ctx.params.get(first) or not ctx.params.get(second):
        logger.info("%s: %s=%s %s=%s (defaulted from roster order)",
                    mode_id, first, first_id, second, second_id)
    return first_id, second_id
