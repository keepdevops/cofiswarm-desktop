"""Save each agent's answer to the RAG store, keyed ``agent://<session>/<agent>``.

The Python modes' copy of the C++ rules in ``rag_agent_ingest.h``; keep them in step.
"""
from __future__ import annotations

import asyncio
import logging
from functools import partial

import aiohttp
from aiohttp import web

from orchestration.modes._helpers.verdict import is_bare_verdict
from orchestration.stack_ports import rag_base

logger = logging.getLogger(__name__)

_WHITESPACE = " \t\r\n\f\v"  # the C++ set; str.strip() alone drops more
_POST_TIMEOUT_SECS = 30
# Both together stay under kill_pids' term_wait (3 s, lifecycle/_proc.py): after it
# `brewctl shutdown` sends SIGKILL, and an unfinished save would vanish unlogged.
_SHUTDOWN_WAIT_SECS = 2
_LATE_WAIT_SECS = 0.5  # for saves started by requests still open at shutdown
_running: set[asyncio.Task] = set()  # the event loop keeps only weak references


def is_failure_text(text: str, agent_id: str) -> bool:
    """An engine failure a route stored as the agent's text (``rag_ingest::is_failure``)."""
    if not text:
        return True
    if text.startswith((f"[{agent_id} error]", f"Connection Error ({agent_id})", "[inproc error]")):
        return True
    return text.startswith(f"Agent {agent_id} (Port ") and " is not responding." in text


async def _post_one(session: aiohttp.ClientSession, url: str, payload: dict[str, str]) -> str:
    """Why the post failed; empty when the sidecar took it."""
    try:
        async with session.post(
            url, json=payload, timeout=aiohttp.ClientTimeout(total=_POST_TIMEOUT_SECS),
        ) as r:
            return "" if 200 <= r.status < 300 else f"HTTP {r.status}"
    except Exception as exc:
        logger.debug("rag ingest-agent post to %s failed", url, exc_info=True)
        return str(exc) or type(exc).__name__  # the caller logs it, once for the run


async def ingest_agent_responses(session_id: str, agent_text: dict[str, str]) -> None:
    """Try every answer, then log one error for the run if any failed.

    Blank answers, engine failures and bare verdicts are not answers; without a
    session there is no key to store them under.
    """
    if not session_id:
        return
    answers = {a: t for a, t in agent_text.items()
               if t.strip(_WHITESPACE) and not is_failure_text(t, a) and not is_bare_verdict(t)}
    if not answers:
        return
    url = f"{rag_base()}/ingest-agent"
    failed: dict[str, str] = {}
    try:
        async with aiohttp.ClientSession() as session:
            for agent_id, text in answers.items():
                payload = {"session_id": session_id, "agent_id": agent_id, "response": text}
                why = await _post_one(session, url, payload)
                if why:
                    failed[agent_id] = why
    finally:  # a save cancelled part way still reports what had failed
        if failed:
            logger.error("rag ingest failed for %d of %d answer(s) (%s) to %s: %s",
                         len(failed), len(answers), ", ".join(failed), url,
                         "; ".join(sorted(set(failed.values()))))


def _finished(session_id: str, agents: str, task: asyncio.Task) -> None:
    _running.discard(task)
    if task.cancelled():
        logger.error("rag ingest cancelled before every answer was saved: session %s (%s)",
                     session_id, agents)
    elif (exc := task.exception()) is not None:
        logger.error("rag ingest failed: session %s (%s): %s", session_id, agents, exc, exc_info=exc)


def start_ingest(session_id: str, agent_text: dict[str, str]) -> None:
    """Save in the background: a slow or failed save never holds up the run."""
    task = asyncio.get_running_loop().create_task(ingest_agent_responses(session_id, dict(agent_text)))
    _running.add(task)
    task.add_done_callback(partial(_finished, session_id, ", ".join(agent_text)))


async def drain(wait_secs: float | None = None) -> None:
    """Give saves still running a moment to finish, then cancel (and log) the rest."""
    if not _running:
        return
    wait = _SHUTDOWN_WAIT_SECS if wait_secs is None else wait_secs
    _, pending = await asyncio.wait(set(_running), timeout=wait)
    for task in pending:
        task.cancel()
    if pending:
        await asyncio.wait(pending)


async def _on_shutdown(_app: web.Application) -> None:
    await drain()


async def _on_cleanup(_app: web.Application) -> None:
    await drain(_LATE_WAIT_SECS)


def register_drain(app: web.Application) -> None:
    """Drain when shutdown starts, and again for saves that started since.

    on_cleanup alone is too late: aiohttp first waits up to 60 s for open requests.
    First in each list, so another hook that raises cannot skip it.
    """
    app.on_shutdown.insert(0, _on_shutdown)
    app.on_cleanup.insert(0, _on_cleanup)
