"""Validation for the /lessons routes. Every refusal is a logged 400 naming the field;
no refusal repeats the value (it may be prompt text, or break the status line)."""
from __future__ import annotations

import logging
from typing import Any, NoReturn

from aiohttp import web

logger = logging.getLogger(__name__)

MAX_ID_CHARS = 200
MAX_LESSON_CHARS = 600
MAX_QUERY_CHARS = 200_000
MAX_K = 10
MAX_VOTES = 50
MAX_PAGE = 200
DEFAULT_PAGE = 50
_MAX_OFFSET = 2**31 - 1


def refuse(problem: str) -> NoReturn:
    logger.error("lessons: refused: %s", problem)
    raise web.HTTPBadRequest(reason=problem)


async def json_object(request: web.Request) -> dict[str, Any]:
    try:
        body = await request.json()
    except web.HTTPException as exc:          # 413: the body is over client_max_size
        logger.error("lessons: %s %s refused: HTTP %d", request.method, request.path, exc.status)
        raise
    except Exception as exc:
        logger.error("lessons: %s %s: unreadable body: %s", request.method, request.path,
                     type(exc).__name__)
        refuse("request body is not valid JSON")
    if not isinstance(body, dict):
        refuse("request body must be a JSON object")
    return body


def _text(value: object, field: str) -> str:
    if not isinstance(value, str):
        refuse(f"'{field}' must be a string")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as exc:
        logger.error("lessons: '%s' (%d chars) cannot be encoded: %s", field, len(value), exc.reason)
        refuse(f"'{field}' contains a lone surrogate")
    return value


def identifier(value: object, field: str, *, empty_ok: bool = False) -> str:
    text = _text(value, field)
    if not text.strip() and not (empty_ok and not text):
        refuse(f"'{field}' must not be blank")
    if len(text) > MAX_ID_CHARS:
        refuse(f"'{field}' must be at most {MAX_ID_CHARS} characters")
    if "\0" in text:
        refuse(f"'{field}' must not contain NUL")
    return text


def prose(value: object, field: str, *, maximum: int | None = None) -> str:
    """Free text with NUL removed (Postgres cannot store it)."""
    text = _text(value, field).replace("\0", "")
    if not text.strip():
        refuse(f"'{field}' must not be blank")
    if maximum is not None and len(text) > maximum:
        refuse(f"'{field}' must be at most {maximum} characters")
    return text


def lesson_text(value: object) -> str:
    text = _text(value, "lesson").replace("\0", "").strip()
    if not 1 <= len(text) <= MAX_LESSON_CHARS:
        refuse(f"'lesson' must be 1 to {MAX_LESSON_CHARS} characters, got {len(text)}")
    return text


def k_value(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= MAX_K:
        refuse(f"'k' must be an integer from 1 to {MAX_K}")
    return value


def distance(value: object) -> float:
    # NaN fails the comparison, and a huge int is compared before it is converted.
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= 2:
        refuse("'max_distance' must be a number from 0 to 2")
    return float(value)


def lesson_ids(value: object) -> list[str]:
    field = "lesson_run_ids"
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_VOTES:
        refuse(f"'{field}' must be a list of 1 to {MAX_VOTES} run ids")
    return list(dict.fromkeys(identifier(v, field) for v in value))


def verdict(body: dict[str, Any]) -> str | None:
    """'up', 'down' or null. Missing is not null: null removes votes."""
    value = body.get("verdict", "")
    if value is not None and not (isinstance(value, str) and value in ("up", "down")):
        refuse("'verdict' must be \"up\", \"down\" or null")
    return value


def page_value(request: web.Request, field: str, *, default: int, minimum: int,
               maximum: int = _MAX_OFFSET) -> int:
    raw = request.query.get(field)
    if raw is None:
        return default
    ok = raw.isascii() and raw.isdigit() and len(raw) <= 10 and minimum <= int(raw) <= maximum
    if not ok:
        refuse(f"'{field}' must be an integer from {minimum} to {maximum}")
    return int(raw)
