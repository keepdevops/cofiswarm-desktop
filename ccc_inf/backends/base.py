"""InferenceBackend ABC — every engine (llama.cpp, MLX, vLLM, ...) implements this."""
from __future__ import annotations

import logging
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, AsyncIterator, Sequence

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class GenerateRequest:
    prompt: str
    max_tokens: int = 512
    temperature: float | None = None  # None: the backend's own setting
    stop: Sequence[str] = ()
    extra: dict[str, Any] | None = None
    # Partial assistant turn the model should CONTINUE rather than answer afresh.
    # Sent as a trailing assistant message, so the backend must return only the
    # new text (llama.cpp echoes the prefill back and the backend strips it).
    #
    # Appending the partial answer to the user message instead does NOT work: a
    # chat endpoint reads that as a user turn ending mid-answer and responds by
    # restarting from the top. That is what made speculative emit the same
    # opening nine times in one response.
    prefill: str = ""
    # Sent instead of the agent's own role for this request. None keeps the role.
    role: str | None = None


class EngineError(RuntimeError):
    """The engine answered with an HTTP error, so there is no reply.

    str(exc) is written for the user. Show it to them, but never pass it on as an
    agent's output: the next agent would take it for work and invent an answer.
    """


@dataclass(frozen=True)
class TokenChunk:
    text: str
    done: bool = False
    meta: dict[str, Any] | None = None


@dataclass(frozen=True)
class HealthStatus:
    ok: bool
    detail: str = ""


class InferenceBackend(ABC):
    """Common surface for all inference engines. Implementations must be async."""

    backend_id: str

    @abstractmethod
    async def generate_stream(self, req: GenerateRequest) -> AsyncIterator[TokenChunk]:
        """Yield TokenChunks; final chunk must have done=True."""

    @abstractmethod
    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        """Return one embedding vector per input text. Batched."""

    @abstractmethod
    async def health(self) -> HealthStatus:
        """Cheap liveness probe."""

    async def close(self) -> None:
        """Optional teardown hook."""
        return None
