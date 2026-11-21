"""Pydantic models for every tool input, and for the dispatch result.

Unknown fields are refused (extra="forbid"), so a misspelt argument from a model
is an error it can see, not a value silently dropped.
"""
from __future__ import annotations

from typing import Annotated, Any

from pydantic import BaseModel, ConfigDict, Field, field_validator


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DispatchInput(_Strict):
    prompt: str = Field(min_length=1)
    session_id: str | None = None
    use_rag: bool = False
    timeout_s: float = Field(600, gt=0, le=3600)

    @field_validator("prompt", mode="before")
    @classmethod
    def _strip(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value


class ConfigureInput(_Strict):
    # Forwarded as-is: the proxy validates the roster (400/409/422).
    config: dict[str, Any]


class SetModeInput(_Strict):
    mode: str = Field(min_length=1)


Port = Annotated[int, Field(ge=1, le=65535)]


class LogsInput(_Strict):
    # /api/logs answers 400 without ports (proxy_routes_logs.h), so they are required.
    ports: list[Port] = Field(min_length=1)


class DispatchResult(BaseModel):
    """What one dispatch produced, per agent. Engine errors never count as output."""
    outputs: dict[str, str] = Field(default_factory=dict)
    errors: dict[str, str] = Field(default_factory=dict)
    session_id: str | None = None
    agents_done: int = 0
    timed_out: bool = False
    completed: bool = False  # True only when the stream sent `done`
