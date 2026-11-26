"""Lessons from earlier accepted runs, for the Python modes: search and render them.

The same search, limits and block as the C++ coordinator (lesson_recall.{h,cpp}):
the RAG sidecar's POST /lessons/search, at most 2 s, and a block of quoted
reference text that drops whole lessons to fit, never cutting one. orchestrate/
recall.py decides who gets it and how much room it has.
"""
from __future__ import annotations

import logging
import re
from typing import Any

import aiohttp

from orchestration.stack_ports import rag_base

logger = logging.getLogger(__name__)

# Maximum cosine distance of a lesson to the prompt; the same as lesson_recall.h's kMaxDistance.
MAX_DISTANCE = 0.25  # measured 2026-11-25, MLX bge-base: rephrasings ≤ 0.19, other tasks' lessons ≥ 0.34
TOP_K = 3
MAX_CHARS = 1200
SEARCH_TIMEOUT_SECS = 2  # the whole call
HEADING = "Lessons from earlier accepted runs. Use only if relevant:"
UNAVAILABLE = "Lessons are unavailable"

_OPEN = '<context source="lessons">\n'
_CLOSE = "</context>\n\n"
# "</context" in a lesson would end the block early, and the rest would read as
# instructions: break it, in any case.
_CLOSING_TAG = re.compile(r"</(context)", re.IGNORECASE)


async def fetch_lessons(query: str) -> list[dict[str, Any]] | None:
    """Lesson dicts {run_id, lesson, distance} from the sidecar; None (logged) on failure."""
    url = f"{rag_base()}/lessons/search"
    payload = {"query": query, "max_distance": MAX_DISTANCE, "k": TOP_K}
    try:
        timeout = aiohttp.ClientTimeout(total=SEARCH_TIMEOUT_SECS)
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.post(url, json=payload) as r:
                if r.status != 200:
                    logger.error("lessons search HTTP %d from %s", r.status, url)
                    return None
                lessons = (await r.json()).get("lessons")
                if not isinstance(lessons, list):
                    raise ValueError("'lessons' is not a list")
                return lessons
    except Exception as exc:
        logger.error("lessons search failed (non-fatal): %s: %s", type(exc).__name__, exc)
        return None


def _quoted(text: str) -> str:
    body = _CLOSING_TAG.sub(r"<\\/\1", text).rstrip()
    return "".join(f"> {line}\n" for line in body.split("\n"))


def render_counted(lessons: list, max_chars: int = MAX_CHARS) -> tuple[str, list[str], int, int]:
    """(block, run ids in it, lessons dropped for size, malformed lessons skipped).

    Whole lessons that do not fit are dropped (logged), never cut; blank ones are
    skipped; malformed ones are skipped (logged)."""
    head = _OPEN + HEADING + "\n"
    body, ids, dropped, malformed = "", [], 0, 0
    for item in lessons:
        if not (isinstance(item, dict) and isinstance(item.get("run_id"), str)
                and isinstance(item.get("lesson"), str)):
            logger.error("lessons: skipped a malformed lesson in the search answer")
            malformed += 1
            continue
        if not item["lesson"].strip():
            continue
        part = ("\n" if body else "") + _quoted(item["lesson"])
        if len(head) + len(body) + len(part) + len(_CLOSE) > max_chars:
            dropped += 1
            continue  # a later, shorter lesson may still fit
        body += part
        ids.append(item["run_id"])
    if dropped:
        logger.warning("lessons: dropped %d of %d lessons (cap %d chars)", dropped, len(lessons), max_chars)
    return (head + body + _CLOSE if ids else ""), ids, dropped, malformed


def render(lessons: list, max_chars: int = MAX_CHARS) -> tuple[str, list[str]]:
    """The block and the run ids in it; ("", []) when none are used."""
    block, ids, _dropped, _malformed = render_counted(lessons, max_chars)
    return block, ids
