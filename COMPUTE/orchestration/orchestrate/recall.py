"""Recalled text for the Python modes: fetch it, and size it to the agents that get it."""
from __future__ import annotations

import logging
from typing import Any

import aiohttp

from orchestration.modes._helpers import CHARS_PER_TOKEN, estimate_tokens, prompt_budget, rag_xml, slot_budget
from orchestration.modes._helpers.roles import pick_roles
from orchestration.modes.base import ModeContext
from orchestration.modes.map_reduce import _widest_agent
from orchestration.orchestrate import lessons_recall
from orchestration.orchestrate.request_check import OrchestrateRequest
from orchestration.stack_ports import rag_base

logger = logging.getLogger(__name__)

# The same wording and limits as the C++ coordinator (recall_cap.h, rag_client.h).
UNAVAILABLE = "Recall is unavailable"
NO_ROOM = "Not enough context to recall"
MAX_CHARS = 3000
MIN_CHARS = 200
RETRIEVE_TIMEOUT_SECS = 8  # the sidecar embeds the query, then gives the database 3 s
# These modes feed their own work (drafts, critiques, findings) into the same room,
# and drop it when none is left, so recall takes at most this share.
ROOM_SHARE = 0.5

_ROLES = {
    "critic_debate": ("generator", "critic"),
    "speculative": ("drafter", "verifier"),
    "tree_of_thought": ("generator", "scorer"),
}


async def fetch_chunks(
    query: str, k: int = 3, sources: list[str] | None = None,
) -> list[dict[str, Any]] | None:
    """Chunk dicts from the RAG ingest service's /retrieve; None (logged) on failure."""
    url = f"{rag_base()}/retrieve"
    payload: dict[str, Any] = {"query": query, "k": k}
    if sources:
        payload["sources"] = list(sources)
    try:
        async with aiohttp.ClientSession() as s:
            async with s.post(url, json=payload, timeout=aiohttp.ClientTimeout(total=RETRIEVE_TIMEOUT_SECS)) as r:
                if r.status != 200:
                    logger.error("rag retrieve HTTP %d from %s", r.status, url)
                    return None
                chunks = (await r.json()).get("chunks") or []
                if not isinstance(chunks, list) or not all(isinstance(c, dict) for c in chunks):
                    raise ValueError("'chunks' is not a list of objects")
                return chunks
    except Exception as exc:
        logger.error("rag retrieve failed (non-fatal): %s", exc)
        return None


def fit_chunks(chunks: list[dict[str, Any]], max_chars: int) -> list[dict[str, Any]]:
    """The leading CHUNKS whose rendered block fits; an oversized first one is truncated."""
    kept = list(chunks)
    while len(kept) > 1 and len(rag_xml(kept)) > max_chars:
        kept.pop()
    if kept and len(rag_xml(kept)) > max_chars:
        content = str(kept[0].get("content", ""))
        room = max_chars - len(rag_xml([{**kept[0], "content": ""}]))
        kept = [{**kept[0], "content": content[:room]}] if room > 0 else []
        if kept:
            logger.warning("rag: first recalled hit truncated from %d to %d chars (cap %d)",
                           len(content), room, max_chars)
    if len(kept) < len(chunks):
        logger.warning("rag: dropped %d of %d recalled hits (cap %d chars)",
                       len(chunks) - len(kept), len(chunks), max_chars)
    return kept


def _recipients(mode_id: str, ctx: ModeContext) -> list[str]:
    """The agents whose prompts carry the recalled text."""
    if mode_id in _ROLES:
        return list(pick_roles(ctx, mode_id, *_ROLES[mode_id]))
    synthesizer = ctx.params.get("synthesizer") or _widest_agent(ctx, ctx.agents)
    workers = [a for a in ctx.agents if a != synthesizer] or ctx.agents
    return [*workers[:len(ctx.params.get("chunks") or [])], synthesizer]


def room_chars(mode_id: str, ctx: ModeContext, prompt: str) -> int:
    """Characters of recalled text that fit every recipient; 0 (logged) if too few."""
    # map_reduce sends each worker a part of the input beside the prompt.
    text = prompt + max(ctx.params.get("chunks") or [""], key=len)
    cfgs = [ctx.agent(a) for a in _recipients(mode_id, ctx)]
    # The modes budget with prompt_budget, whose environment override may lower the
    # room recall shares with them, but never raise what the slot holds.
    tokens, smallest = min((min(slot_budget(c.context, c.max_tokens), prompt_budget(c.context, c.max_tokens))
                            - estimate_tokens(c.system_prompt) - estimate_tokens(text), c.name) for c in cfgs)
    room = min(MAX_CHARS, int(tokens * CHARS_PER_TOKEN * ROOM_SHARE))
    if room >= MIN_CHARS:
        return room
    logger.warning("rag: no room to recall: %s has %d prompt tokens left", smallest, tokens)
    return 0


async def _recall_lessons(req: OrchestrateRequest, room: int) -> tuple[str, dict[str, Any]]:
    """The lessons block, sized to the whole room, and its meta: the run ids rendered,
    and lessons_reason when none could be used for a reason other than no match."""
    if not req.use_lessons:
        return "", {}
    if room < MIN_CHARS:
        return "", {"lessons": [], "lessons_reason": NO_ROOM}
    found = await lessons_recall.fetch_lessons(req.prompt)
    if found is None:
        return "", {"lessons": [], "lessons_reason": lessons_recall.UNAVAILABLE}
    block, ids, too_big, malformed = lessons_recall.render_counted(found, min(room, lessons_recall.MAX_CHARS))
    meta: dict[str, Any] = {"lessons": ids}
    if not ids and too_big:
        meta["lessons_reason"] = NO_ROOM
    elif not ids and malformed and malformed == len(found):
        meta["lessons_reason"] = lessons_recall.UNAVAILABLE
    # else nothing usable matched (none, or blank only): not a reason
    if "lessons_reason" in meta:
        logger.warning("lessons: none used: %s", meta["lessons_reason"])
    return block, meta


async def _recall_chunks(req: OrchestrateRequest, ctx: ModeContext,
                         room: int | None) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """The RAG chunks that fit in ROOM, and their meta (rag_chunks or rag_reason).

    ROOM None: worked out only once some chunk matched, as before lessons, so a plain
    miss never depends on the roster."""
    k = req.rag_top_k or 3
    min_score = 1.0 if req.rag_min_score is None else req.rag_min_score
    sources = [s for s in (req.rag_sources or []) if s.strip()]
    chunks = await fetch_chunks(req.prompt, k=k, sources=sources or None)
    if chunks is None:
        return [], {"rag_reason": UNAVAILABLE}
    try:
        chunks = [c for c in chunks if float(c.get("distance", 0.0)) <= min_score]
        if not chunks:
            return [], {}
        if room is None:
            room = room_chars(req.mode, ctx, req.prompt)
        chunks = fit_chunks(chunks, room) if room else []
    except Exception as exc:
        logger.error("rag recall skipped (non-fatal): %s", exc)
        return [], {"rag_reason": UNAVAILABLE}
    if not chunks:
        return [], {"rag_reason": NO_ROOM}
    return chunks, {"rag_chunks": chunks}


async def recall_for(req: OrchestrateRequest, ctx: ModeContext) -> dict[str, Any]:
    """Put the lessons and recalled chunks that fit in ctx.params; return the meta.

    Lessons (use_lessons) go first, in ctx.params["lessons_context"], and the chunks
    (use_rag) get the room they leave, in ctx.params["rag_context"]. ``min_score`` is
    the maximum cosine distance to accept (1.0 = no filter), matching the C++
    coordinator (rag_client.cpp) and the UI tooltip. The meta has rag_chunks (what
    was used) or rag_reason, and lessons (the run ids used) and lessons_reason.
    """
    if not (req.use_rag or req.use_lessons):
        return {}
    room: int | None = None  # without lessons, recall works it out lazily, as it always has
    block, meta = "", {}
    if req.use_lessons:
        try:
            room = room_chars(req.mode, ctx, req.prompt)
        except Exception as exc:
            logger.error("recall skipped (non-fatal): %s", exc)
            failed: dict[str, Any] = {"rag_reason": UNAVAILABLE} if req.use_rag else {}
            return {**failed, "lessons": [], "lessons_reason": lessons_recall.UNAVAILABLE}
        block, meta = await _recall_lessons(req, room)
    if block:
        ctx.params = {**ctx.params, "lessons_context": block}
    if req.use_rag:
        left = None if room is None else room - len(block)
        if left is not None and left < MIN_CHARS:
            left = 0
        chunks, rag_meta = await _recall_chunks(req, ctx, left)
        if chunks:
            ctx.params = {**ctx.params, "rag_context": chunks}
        meta.update(rag_meta)
    return meta
