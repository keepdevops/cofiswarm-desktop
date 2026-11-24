"""collect_stream: fold the architect SSE stream into a per-agent DispatchResult.

Event shapes come from the coordinator (coordinator_routes_architect_stream.cpp,
stream_shown.h): `token` {agent, delta}, `error` {agent, error}, `session`
{session_id}, `agent_done` {agent}, then `done`. Other events (stage, routing,
rag, metrics, selected, synthesis_start, graph_stop) are progress the UI draws;
ignored here.

An `error` event's text goes to `errors`, never `outputs`. An `error` with no
agent is the proxy's own failure (coordinator offline, a refusal such as 429, or
300 s of silence: proxy_sse_error.h) and is kept under STREAM_KEY. So is a stream
that breaks or ends without `done`: `completed` is True only after `done`.
"""
from __future__ import annotations

import asyncio
import logging
from typing import AsyncIterator, Awaitable, Callable

from ..data.stack_client import SseEvent, StackStreamBroken
from .schemas import DispatchResult

logger = logging.getLogger(__name__)

ProgressFn = Callable[[int, str], Awaitable[None]]

STREAM_KEY = "_stream"  # errors that belong to the stream, not to one agent


def _agent(event: SseEvent) -> str | None:
    agent = (event.data or {}).get("agent")
    if isinstance(agent, str) and agent:
        return agent
    logger.warning("dispatch: %s event without an agent skipped: %s", event.event, event.raw[:200])
    return None


async def _fold(events: AsyncIterator[SseEvent], result: DispatchResult,
                on_progress: ProgressFn | None) -> None:
    async for event in events:
        if event.event == "done":
            result.completed = True
            return
        if event.event == "error" and not (event.data or {}).get("agent"):
            msg = str((event.data or {}).get("error") or event.raw)
            result.errors[STREAM_KEY] = msg
            logger.error("dispatch: the stream reported a failure: %s", msg)
            continue
        if event.event == "session":
            sid = (event.data or {}).get("session_id")
            result.session_id = sid if isinstance(sid, str) else result.session_id
        elif event.event in ("token", "error", "agent_done"):
            agent = _agent(event)
            if agent is None:
                continue
            if event.event == "token":
                delta = event.data.get("delta")
                if isinstance(delta, str):
                    result.outputs[agent] = result.outputs.get(agent, "") + delta
            elif event.event == "error":
                result.errors[agent] = str(event.data.get("error", ""))
                logger.error("dispatch: agent %s failed: %s", agent, result.errors[agent])
            else:
                result.agents_done += 1
                if on_progress is not None:
                    await on_progress(result.agents_done, agent)


async def collect_stream(events: AsyncIterator[SseEvent], *, timeout_s: float,
                         on_progress: ProgressFn | None = None) -> DispatchResult:
    result = DispatchResult()
    try:
        async with asyncio.timeout(timeout_s):
            await _fold(events, result, on_progress)
    except TimeoutError:
        result.timed_out = True
        logger.warning("dispatch: no `done` after %.0fs; closing the stream (the run stops) and "
                       "returning partial output from %d agent(s)", timeout_s, len(result.outputs))
    except StackStreamBroken as exc:
        result.errors[STREAM_KEY] = str(exc)
        logger.error("dispatch: %s; returning partial output", exc)
    finally:
        aclose = getattr(events, "aclose", None)
        if aclose is not None:
            await aclose()  # release the HTTP stream
    if not (result.completed or result.timed_out or STREAM_KEY in result.errors):
        result.errors[STREAM_KEY] = "the stream ended before `done`; the run may be incomplete"
        logger.error("dispatch: %s", result.errors[STREAM_KEY])
    return result
