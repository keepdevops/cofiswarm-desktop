"""Schema for POST /api/orchestrate and /api/orchestrate/stream bodies.

Every field is typed and each mode's settings are bounded before a mode runs.
Settings used to go straight to the modes: `"depth": "abc"` failed mid-run,
`"params": [1]` crashed on `.get`, and nothing bounded `branching`, so a single
request could start a thousand generator calls at once.
"""
from __future__ import annotations

import logging
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr, ValidationError

logger = logging.getLogger(__name__)

Role = Optional[StrictStr]  # an agent name; unset falls back to roster order


class RequestError(ValueError):
    """The body was refused; the message names the field, for a 400 reason."""


class _Body(BaseModel):
    model_config = ConfigDict(extra="ignore")
    mode: StrictStr
    prompt: StrictStr
    session_id: Optional[StrictStr] = None
    save_to_rag: StrictBool = True
    use_rag: StrictBool = False
    use_lessons: StrictBool = False
    rag_top_k: Optional[int] = Field(None, ge=1, le=20, strict=True)
    rag_min_score: Optional[float] = Field(None, ge=0.0, le=2.0)
    rag_sources: Optional[list[StrictStr]] = None
    params: Optional[dict[str, Any]] = None


class _Params(BaseModel):
    model_config = ConfigDict(extra="ignore")


class TreeOfThoughtParams(_Params):
    generator: Role = None
    scorer: Role = None
    depth: int = Field(2, ge=1, le=5)
    branching: int = Field(3, ge=1, le=5)
    prune_below: float = Field(4.0, ge=0.0, le=10.0)


class CriticDebateParams(_Params):
    generator: Role = None
    critic: Role = None
    max_rounds: int = Field(3, ge=1, le=10)


class SpeculativeParams(_Params):
    drafter: Role = None
    verifier: Role = None
    block_size: int = Field(32, ge=1, le=256)


class MapReduceParams(_Params):
    chunks: list[StrictStr] = Field(default_factory=list, max_length=32)
    synthesizer: Role = None


MODE_PARAMS: dict[str, type[_Params]] = {
    "tree_of_thought": TreeOfThoughtParams,
    "critic_debate": CriticDebateParams,
    "speculative": SpeculativeParams,
    "map_reduce": MapReduceParams,
}


class OrchestrateRequest(BaseModel):
    mode: str
    prompt: str
    session_id: Optional[str]
    save_to_rag: bool
    use_rag: bool
    use_lessons: bool
    rag_top_k: Optional[int]
    rag_min_score: Optional[float]
    rag_sources: Optional[list[str]]
    params: dict[str, Any]


def _first_problem(exc: ValidationError, prefix: str = "") -> str:
    err = exc.errors()[0]
    where = ".".join(str(p) for p in err.get("loc", ())) or "body"
    return f"'{prefix}{where}': {err.get('msg', 'invalid')}"


def read_request(body: Any) -> OrchestrateRequest:
    """The checked request, or RequestError naming the first bad field."""
    if not isinstance(body, dict):
        raise RequestError(f"request body must be a JSON object, not {type(body).__name__}")
    try:
        b = _Body.model_validate(body)
    except ValidationError as exc:
        raise RequestError(_first_problem(exc)) from None

    mode, prompt = b.mode.strip(), b.prompt.strip()
    if not mode:
        raise RequestError("'mode' must be a non-empty string")
    if not prompt:
        raise RequestError("'prompt' must be a non-empty string")
    schema = MODE_PARAMS.get(mode)
    if schema is None:
        raise RequestError(f"unknown Python mode {mode!r} — choose from {list(MODE_PARAMS)}")

    raw = b.params or {}
    try:
        p = schema.model_validate(raw)
    except ValidationError as exc:
        raise RequestError(_first_problem(exc, "params.")) from None
    dropped = sorted(set(raw) - set(schema.model_fields))
    if dropped:
        logger.warning("orchestrate: mode=%s ignoring unknown params %s", mode, dropped)

    return OrchestrateRequest(
        mode=mode, prompt=prompt, session_id=b.session_id, save_to_rag=b.save_to_rag,
        use_rag=b.use_rag, use_lessons=b.use_lessons, rag_top_k=b.rag_top_k, rag_min_score=b.rag_min_score,
        rag_sources=b.rag_sources, params=p.model_dump(exclude_none=True),
    )
