"""MlxBackend — InferenceBackend implementation for mlx_lm.server endpoints.

Key MLX-specific behaviours (mirrors cpp_core/src/agent_client.cpp MLX path):
  - system_prompt is merged into the user turn as a single message (no system role)
  - health probe uses GET /v1/models, not /health
  - inflight counter is maintained per-port for pressure reporting
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import AsyncIterator, Sequence

import aiohttp

from backends.base import EngineError, GenerateRequest, HealthStatus, InferenceBackend, TokenChunk
from orchestration.orchestrate.sampling_filters import apply as apply_sampling_filters

logger = logging.getLogger(__name__)

# Per-port inflight counters and serialization semaphores.
_inflight: dict[int, int] = {}
_inflight_lock = asyncio.Lock()
_port_semaphores: dict[int, asyncio.Semaphore] = {}
_semaphores_lock = asyncio.Lock()


async def _get_semaphore(port: int) -> asyncio.Semaphore:
    async with _semaphores_lock:
        if port not in _port_semaphores:
            _port_semaphores[port] = asyncio.Semaphore(1)
        return _port_semaphores[port]


async def _inc(port: int) -> None:
    async with _inflight_lock:
        _inflight[port] = _inflight.get(port, 0) + 1


async def _dec(port: int) -> None:
    async with _inflight_lock:
        _inflight[port] = max(0, _inflight.get(port, 0) - 1)


def get_pressure() -> dict[int, int]:
    return dict(_inflight)


# llama.cpp's words when the context shared by every request it is serving runs
# out mid-generation. It fails all of them at once, so on its own the message
# reads as if this one prompt were too big. Same text as agent_stream_error.h.
_SHARED_CONTEXT_FULL = "Context size has been exceeded."
_SHARED_CONTEXT_TEXT = ("the engine ran out of context while serving several agents at once, "
                        "and stopped all of them. Run fewer agents on this engine at a time, "
                        "shorten the prompt, or raise its Context.")


def _error_object(agent_id: str, body: str):
    """The ``error`` member of an engine's JSON error body, or None."""
    try:
        data = json.loads(body)
    except json.JSONDecodeError as exc:
        logger.error("mlx-backend %s: unreadable error body: %s", agent_id, exc)
        return None
    return data.get("error") if isinstance(data, dict) else None


def _engine_error_text(agent_id: str, status: int, body: str) -> str:
    """The engine's own words for a failed request, or at least its status."""
    err = _error_object(agent_id, body)
    if isinstance(err, str):
        return f"Agent {agent_id}: the engine returned HTTP {status}: {err}"
    if not isinstance(err, dict):
        return f"Agent {agent_id}: the engine returned HTTP {status}."
    need, ctx = err.get("n_prompt_tokens"), err.get("n_ctx")
    if err.get("type") == "exceed_context_size_error" and need and ctx:
        return (f"Agent {agent_id}: this prompt is too long. It needs {need} tokens, but the "
                f"model's context holds {ctx}. Shorten the prompt or raise this agent's Context.")
    message = err.get("message")
    if message == _SHARED_CONTEXT_FULL:
        return f"Agent {agent_id}: {_SHARED_CONTEXT_TEXT}"
    return (f"Agent {agent_id}: the engine returned HTTP {status}: {message}" if message
            else f"Agent {agent_id}: the engine returned HTTP {status}.")


def _engine_stream_error_text(agent_id: str, err) -> str:
    """The same for an error frame that ended a stream already under way."""
    message = err.get("message") if isinstance(err, dict) else err if isinstance(err, str) else None
    logger.error("mlx-backend %s: engine stopped mid-reply: %s", agent_id, message or err)
    if message == _SHARED_CONTEXT_FULL:
        return f"Agent {agent_id}: {_SHARED_CONTEXT_TEXT}"
    if not message:
        return f"Agent {agent_id}: the engine stopped this reply with an unreadable error."
    return f"Agent {agent_id}: the engine stopped this reply: {message}"


class _PrefillStripper:
    """Removes an echoed prefill from a token stream, if the server echoes one.

    llama.cpp replays the trailing assistant message before its continuation, and
    fuses it into the first SSE chunk ("<prefill> ensuring"), so the echo cannot
    be dropped by skipping a chunk — it has to be consumed character-wise.

    Servers that do NOT echo must keep working, so this buffers only while what
    it has seen is still a prefix of the prefill. The moment the stream diverges
    it releases everything, which means a non-echoing backend loses nothing.
    """

    def __init__(self, prefill: str) -> None:
        self.want = prefill
        self.seen = ""
        self.done = not prefill

    def feed(self, text: str) -> str:
        if self.done:
            return text
        self.seen += text
        if self.seen.startswith(self.want):
            self.done = True
            return self.seen[len(self.want):]
        if self.want.startswith(self.seen):
            return ""  # still matching — keep buffering
        # Diverged: this server did not echo. Release what we held back.
        self.done = True
        out, self.seen = self.seen, ""
        return out


class MlxBackend(InferenceBackend):
    """Streams from one mlx_lm.server instance (OpenAI-compatible)."""

    backend_id = "mlx"

    def __init__(self, port: int, agent_id: str, system_prompt: str = "",
                 max_tokens: int = 512, temperature: float = 0.2) -> None:
        self.port = port
        self.agent_id = agent_id
        self.system_prompt = system_prompt
        self.max_tokens = max_tokens
        self.temperature = temperature
        self.base_url = f"http://127.0.0.1:{port}/v1"
        self._session: aiohttp.ClientSession | None = None

    def _get_session(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            # No keep-alive: llama-server drops the connection once a stream ends, so
            # reusing it fails every second call on the same agent with "Can not
            # write request body". That hit any mode calling one agent twice.
            self._session = aiohttp.ClientSession(
                connector=aiohttp.TCPConnector(force_close=True),
                timeout=aiohttp.ClientTimeout(total=300, connect=5),
            )
        return self._session

    def _build_messages(self, prompt: str, prefill: str = "", role: str | None = None) -> list[dict]:
        """Merge system_prompt + prompt into a single user message (MLX convention).

        A non-empty PREFILL is appended as a trailing assistant turn, which is how
        an OpenAI-compatible endpoint is asked to continue a partial answer rather
        than start a new one.
        """
        system = self.system_prompt if role is None else role
        if system:
            content = f"{system}\n\n{prompt}"
        else:
            content = prompt
        messages = [{"role": "user", "content": content}]
        if prefill:
            messages.append({"role": "assistant", "content": prefill})
        return messages

    async def generate_stream(self, req: GenerateRequest) -> AsyncIterator[TokenChunk]:
        messages = self._build_messages(req.prompt, req.prefill, req.role)
        # Omit the OpenAI "model" field: mlx_lm.server serves the single model it
        # was launched with and returns 404 for an unknown id like "default". The
        # C++ MLX path (agent_stream_llama.h stream_mlx) omits it for the same reason.
        payload = {
            "messages": messages,
            "max_tokens": req.max_tokens or self.max_tokens,
            "temperature": self.temperature if req.temperature is None else req.temperature,
            "stream": True,
        }
        # Same top_k/top_p/min_p on every engine (sampling_filters.py).
        apply_sampling_filters(payload)
        if req.stop:
            payload["stop"] = list(req.stop)

        # Pending from here, while queued on the port's semaphore too: the C++
        # agent_inflight counts waiting requests, and /api/orchestrate/pressure
        # reports this counter in the same shape.
        await _inc(self.port)
        try:
            sem = await _get_semaphore(self.port)
            async with sem:
                async for chunk in self._do_generate(req, messages, payload):
                    yield chunk
        finally:
            await _dec(self.port)

    async def _do_generate(self, req: GenerateRequest, messages: list, payload: dict) -> AsyncIterator[TokenChunk]:
        t_start = time.monotonic()
        completion_tokens = 0
        strip = _PrefillStripper(req.prefill)
        finish_reason = None

        try:
            session = self._get_session()
            async with session.post(
                f"{self.base_url}/chat/completions", json=payload
            ) as resp:
                if resp.status != 200:
                    body = await resp.text()
                    logger.error("mlx-backend %s: HTTP %d: %s", self.agent_id, resp.status, body)
                    raise EngineError(_engine_error_text(self.agent_id, resp.status, body))

                async for raw in resp.content:
                    line = raw.decode("utf-8", errors="replace").strip()
                    if not line or not line.startswith("data:"):
                        continue
                    payload_str = line[5:].strip()
                    if payload_str == "[DONE]":
                        break
                    try:
                        data = json.loads(payload_str)
                    except json.JSONDecodeError as exc:
                        logger.error("mlx-backend %s: bad SSE JSON: %s", self.agent_id, exc)
                        continue
                    if isinstance(data, dict) and "error" in data:
                        # Sent on a 200 stream when generation fails part-way.
                        raise EngineError(_engine_stream_error_text(self.agent_id, data["error"]))
                    choice = data.get("choices", [{}])[0]
                    finish_reason = choice.get("finish_reason") or finish_reason
                    delta = choice.get("delta", {})
                    text = delta.get("content", "")
                    if text:
                        completion_tokens += 1
                        text = strip.feed(text)
                        if text:
                            yield TokenChunk(text=text)

        except asyncio.TimeoutError:
            logger.error("mlx-backend %s: request timed out", self.agent_id)
            raise EngineError(f"Agent {self.agent_id}: the engine timed out.") from None
        except aiohttp.ClientError as exc:
            logger.error("mlx-backend %s: connection error: %s", self.agent_id, exc)
            raise EngineError(f"Agent {self.agent_id} (port {self.port}) is not responding.") from exc
        finally:
            elapsed = time.monotonic() - t_start
            logger.debug("mlx-backend %s: %d tokens in %.2fs", self.agent_id, completion_tokens, elapsed)

        yield TokenChunk(text="", done=True,
                         meta={"finish_reason": finish_reason} if finish_reason else None)

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        logger.error("mlx-backend %s: embed() not supported — use RAG sidecar", self.agent_id)
        raise NotImplementedError("MLX coordinator does not serve embeddings directly")

    async def health(self) -> HealthStatus:
        """Probe via GET /v1/models — mlx_lm.server exposes this, not /health."""
        try:
            session = self._get_session()
            async with session.get(f"{self.base_url}/models", timeout=aiohttp.ClientTimeout(total=5)) as resp:
                if resp.status == 200:
                    return HealthStatus(ok=True, detail=f"port {self.port} ok")
                return HealthStatus(ok=False, detail=f"port {self.port} HTTP {resp.status}")
        except Exception as exc:
            logger.error("mlx-backend %s: health check failed: %s", self.agent_id, exc)
            return HealthStatus(ok=False, detail=str(exc))

    async def close(self) -> None:
        if self._session and not self._session.closed:
            await self._session.close()
