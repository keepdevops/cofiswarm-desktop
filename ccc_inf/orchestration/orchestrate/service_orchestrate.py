"""POST /api/orchestrate — dispatch map_reduce, speculative, critic_debate, tree_of_thought."""
from __future__ import annotations

import json
import logging
import time
import uuid
from typing import Any

import aiohttp
from aiohttp import web

from orchestration.http_cors import apply_cors
from orchestration.stack_ports import rag_base
from orchestration.modes.base import ModeContext
from orchestration.modes.critic_debate import CriticDebateMode
from orchestration.modes.map_reduce import MapReduceMode
from orchestration.modes.speculative import SpeculativeMode
from orchestration.modes.tree_of_thought import TreeOfThoughtMode
from orchestration.memory_utils import check_mode_memory_ok

logger = logging.getLogger(__name__)


async def _fetch_rag_chunks(
    query: str, k: int = 3, sources: list[str] | None = None,
) -> list[dict[str, Any]]:
    """Call the RAG ingest service /retrieve and return chunk dicts."""
    url = f"{rag_base()}/retrieve"
    payload: dict[str, Any] = {"query": query, "k": k}
    if sources:
        payload["sources"] = list(sources)
    try:
        async with aiohttp.ClientSession() as s:
            async with s.post(url, json=payload, timeout=aiohttp.ClientTimeout(total=10)) as r:
                if r.status != 200:
                    logger.error("rag retrieve HTTP %d from %s", r.status, url)
                    return []
                data = await r.json()
                return data.get("chunks") or []
    except Exception as exc:
        logger.error("rag retrieve failed (non-fatal): %s", exc)
        return []


async def _ingest_agent_responses(
    session_id: str, agent_text: dict[str, str],
) -> None:
    """Feed each agent's session response into the RAG store (agent:// keyed).

    Non-fatal: ingest failures are logged and never affect the orchestration
    result. Skips empty session ids / responses. Mirrors the C++ coordinator's
    ``ingest_agent_responses`` so both dispatch paths ground RAG only in
    in-session agent generation.
    """
    if not session_id:
        return
    url = f"{rag_base()}/ingest-agent"
    async with aiohttp.ClientSession() as s:
        for agent_id, text in agent_text.items():
            if not text or not text.strip():
                continue
            payload = {"session_id": session_id, "agent_id": agent_id, "response": text}
            try:
                async with s.post(
                    url, json=payload, timeout=aiohttp.ClientTimeout(total=30),
                ) as r:
                    if r.status != 200:
                        logger.error("rag ingest-agent HTTP %d for %s/%s",
                                     r.status, session_id, agent_id)
            except Exception as exc:
                logger.error("rag ingest-agent failed (non-fatal) %s/%s: %s",
                             session_id, agent_id, exc)


async def _rag_context_for(body: dict[str, Any], prompt: str) -> list[dict[str, Any]]:
    """Retrieve top-k RAG chunks for a request, filtered by min_score.

    ``min_score`` is the maximum cosine distance to accept (1.0 = no filter),
    matching the C++ coordinator (rag_client.cpp) and the UI tooltip. Returns []
    when RAG is disabled or nothing passes the filter.
    """
    if not body.get("use_rag"):
        return []
    k = int(body.get("rag_top_k") or 3)
    min_score = float(body.get("rag_min_score", 1.0))
    raw_sources = body.get("rag_sources")
    sources = [s for s in raw_sources if isinstance(s, str) and s.strip()] \
        if isinstance(raw_sources, list) else None
    chunks = await _fetch_rag_chunks(prompt, k=k, sources=sources or None)
    return [c for c in chunks if float(c.get("distance", 0.0)) <= min_score]


_PYTHON_MODES = {m.mode_id: m for m in [MapReduceMode(), SpeculativeMode(), CriticDebateMode(), TreeOfThoughtMode()]}


async def handle_orchestrate(request: web.Request) -> web.Response:
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError(f"expected JSON object, got {type(body).__name__}")
    except Exception as exc:
        logger.error("orchestrate: bad JSON: %s", exc)
        raise web.HTTPBadRequest(reason="invalid JSON")

    mode_id = (body.get("mode") or "").strip()
    if not mode_id:
        raise web.HTTPBadRequest(reason="'mode' required")

    prompt = (body.get("prompt") or "").strip()
    if not prompt:
        raise web.HTTPBadRequest(reason="'prompt' required")

    mode = _PYTHON_MODES.get(mode_id)
    if mode is None:
        raise web.HTTPBadRequest(
            reason=f"unknown Python mode {mode_id!r} — choose from {list(_PYTHON_MODES)}"
        )

    mem_ok, mem_err = check_mode_memory_ok(mode_id, request.app["roster"].backends.values())
    if not mem_ok:
        logger.warning("orchestrate: memory guard blocked mode=%s: %s", mode_id, mem_err)
        raise web.HTTPServiceUnavailable(reason=mem_err)

    session_id = (body.get("session_id") or "").strip() or str(uuid.uuid4())
    save_to_rag = bool(body.get("save_to_rag", True))
    params: dict[str, Any] = body.get("params") or {}

    # Retrieve top-k chunks (filtered by min_score) and inject into params so the
    # mode can cite sources in each chunk prompt and the synthesizer output.
    rag_chunks = await _rag_context_for(body, prompt)
    if rag_chunks:
        params = {**params, "rag_context": rag_chunks}

    try:
        ctx = ModeContext(
            swarm=request.app["roster"].swarm,
            backends=request.app["roster"].backends,
            agents=list(request.app["roster"].swarm),
            params=params,
            request_id=session_id,
        )
        parts: list[str] = []
        agent_text: dict[str, str] = {}  # agent_id → accumulated response text
        meta: dict[str, Any] = {}
        async for event in mode.execute(ctx, prompt):
            if event.kind == "token":
                parts.append(event.text)
                if event.agent_id:
                    agent_text[event.agent_id] = agent_text.get(event.agent_id, "") + event.text
            elif event.kind == "result":
                parts = [event.text]  # the mode's own answer, not every phase's tokens
                meta = dict(event.meta or {})
            elif event.kind == "error":
                logger.error("orchestrate: mode=%s agent=%s error: %s",
                             mode_id, event.agent_id, event.text)
    except Exception as exc:
        logger.error("orchestrate: mode=%s session=%s failed: %s", mode_id, session_id, exc)
        raise web.HTTPInternalServerError(reason=str(exc))

    if save_to_rag:
        await _ingest_agent_responses(session_id, agent_text)

    rag_context = params.get("rag_context") or []
    if rag_context:
        meta = {**meta, "rag_chunks": rag_context}
    return web.json_response({"result": "".join(parts), "session_id": session_id, "mode": mode_id, "meta": meta})


async def handle_orchestrate_stream(request: web.Request) -> web.StreamResponse:
    """POST /api/orchestrate/stream — SSE streaming variant of handle_orchestrate."""
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError(f"expected JSON object, got {type(body).__name__}")
    except Exception as exc:
        logger.error("orchestrate/stream: bad JSON: %s", exc)
        raise web.HTTPBadRequest(reason="invalid JSON")

    mode_id = (body.get("mode") or "").strip()
    prompt = (body.get("prompt") or "").strip()
    if not mode_id:
        raise web.HTTPBadRequest(reason="'mode' required")
    if not prompt:
        raise web.HTTPBadRequest(reason="'prompt' required")

    mode = _PYTHON_MODES.get(mode_id)
    if mode is None:
        raise web.HTTPBadRequest(
            reason=f"unknown Python mode {mode_id!r} — choose from {list(_PYTHON_MODES)}"
        )

    mem_ok, mem_err = check_mode_memory_ok(mode_id, request.app["roster"].backends.values())
    if not mem_ok:
        logger.warning("orchestrate/stream: memory guard blocked mode=%s: %s", mode_id, mem_err)
        raise web.HTTPServiceUnavailable(reason=mem_err)

    session_id = (body.get("session_id") or "").strip() or str(uuid.uuid4())
    save_to_rag = bool(body.get("save_to_rag", True))
    params: dict[str, Any] = body.get("params") or {}

    rag_chunks = await _rag_context_for(body, prompt)
    if rag_chunks:
        params = {**params, "rag_context": rag_chunks}

    resp = web.StreamResponse(headers={
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
    })
    apply_cors(resp)
    await resp.prepare(request)

    async def send(event: str, data: str) -> None:
        await resp.write(f"event: {event}\ndata: {data}\n\n".encode())

    result_parts: list[str] = []
    agent_text: dict[str, str] = {}     # agent_id → accumulated response text
    final_meta: dict[str, Any] = {}
    token_counts: dict[str, int] = {}   # agent_id → word-approximate token count
    agent_elapsed: dict[str, float] = {}  # agent_id → accumulated ms
    agent_start_ts: dict[str, float] = {}  # agent_id → monotonic start time
    try:
        ctx = ModeContext(
            swarm=request.app["roster"].swarm,
            backends=request.app["roster"].backends,
            agents=list(request.app["roster"].swarm),
            params=params,
            request_id=session_id,
        )
        async for event in mode.execute(ctx, prompt):
            if event.kind == "token":
                result_parts.append(event.text)
                if event.agent_id:
                    token_counts[event.agent_id] = (
                        token_counts.get(event.agent_id, 0) + len(event.text.split())
                    )
                    agent_text[event.agent_id] = (
                        agent_text.get(event.agent_id, "") + event.text
                    )
                await send("token", json.dumps(
                    {"agent_id": event.agent_id, "text": event.text}))
            elif event.kind == "agent_start":
                if event.agent_id:
                    agent_start_ts[event.agent_id] = time.monotonic()
                await send("agent_start", json.dumps(
                    {"agent_id": event.agent_id, "meta": event.meta}))
            elif event.kind == "agent_end":
                if event.agent_id and event.agent_id in agent_start_ts:
                    elapsed_ms = (time.monotonic() - agent_start_ts.pop(event.agent_id)) * 1000
                    agent_elapsed[event.agent_id] = (
                        agent_elapsed.get(event.agent_id, 0.0) + elapsed_ms
                    )
                await send("agent_end", json.dumps(
                    {"agent_id": event.agent_id}))
            elif event.kind == "result":
                result_parts = [event.text]  # the mode's own answer, not every phase's tokens
                final_meta = dict(event.meta or {})
            elif event.kind == "error":
                logger.error("orchestrate/stream: mode=%s agent=%s error: %s",
                             mode_id, event.agent_id, event.text)
                await send("error", json.dumps(
                    {"agent_id": event.agent_id, "error": event.text}))
    except ConnectionResetError:  # Stop, reload or a closed tab: a normal end, nobody to tell
        logger.info("orchestrate/stream: mode=%s session=%s stopped: client disconnected", mode_id, session_id)
        return resp
    except Exception as exc:
        logger.error("orchestrate/stream: mode=%s session=%s failed: %s",
                     mode_id, session_id, exc)
        await send("error", json.dumps({"agent_id": None, "error": str(exc)}))
        return resp

    if save_to_rag:
        await _ingest_agent_responses(session_id, agent_text)

    rag_context = params.get("rag_context") or []
    if rag_context:
        final_meta = {**final_meta, "rag_chunks": rag_context}
    all_agent_ids = set(token_counts) | set(agent_elapsed)
    if all_agent_ids:
        final_meta = {
            **final_meta,
            "timings": {
                agent_id: {
                    "completion_tokens": token_counts.get(agent_id, 0),
                    "total_ms": int(agent_elapsed.get(agent_id, 0.0)),
                }
                for agent_id in all_agent_ids
            },
        }
    await send("done", json.dumps({
        "result": "".join(result_parts),
        "session_id": session_id,
        "mode": mode_id,
        "meta": final_meta,
    }))
    return resp


def register_orchestrate_routes(app: web.Application) -> None:
    app.router.add_post("/api/orchestrate", handle_orchestrate)
    app.router.add_post("/api/orchestrate/stream", handle_orchestrate_stream)
