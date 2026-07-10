"""Structured JSON logging via structlog.

Standard fields: ts (ISO-8601), level, logger, event, request_id, agent_id,
mode, backend. Output goes to stderr by default; configure_logging() can
redirect to agent_logs/<name>.jsonl.
"""
from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from typing import Any

# Lazy/optional dependency: structlog is only needed for structured JSON logging.
# Lightweight consumers (e.g. `brewctl down`, which transitively imports this
# module via orchestration.telemetry) must not hard-fail when structlog is
# absent. Guard the import and degrade to stdlib logging instead.
try:
    import structlog

    _HAVE_STRUCTLOG = True
except ImportError as exc:  # pragma: no cover - depends on env
    structlog = None  # type: ignore[assignment]
    _HAVE_STRUCTLOG = False
    logging.getLogger("orchestration.telemetry").warning(
        "structlog not installed (%s); falling back to stdlib logging. "
        "Install it (`pip install structlog`) for structured JSON logs.",
        exc,
    )

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_LOG_DIR = REPO_ROOT / "agent_logs"


def configure_logging(
    log_name: str | None = None,
    level: int = logging.INFO,
    log_dir: Path = DEFAULT_LOG_DIR,
) -> None:
    """Configure structlog + stdlib logging to emit JSON lines.

    If log_name is given, also tee to agent_logs/<name>.jsonl. Otherwise stderr only.
    Idempotent: safe to call multiple times.
    """
    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stderr)]
    if log_name:
        log_dir.mkdir(parents=True, exist_ok=True)
        handlers.append(logging.FileHandler(log_dir / f"{log_name}.jsonl"))

    if not _HAVE_STRUCTLOG:
        # No structlog: configure plain stdlib logging so calls still emit output.
        logging.basicConfig(
            format="%(asctime)s %(levelname)s %(name)s %(message)s",
            handlers=handlers,
            level=level,
            force=True,
        )
        return

    logging.basicConfig(
        format="%(message)s",
        handlers=handlers,
        level=level,
        force=True,
    )

    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.stdlib.add_log_level,
            structlog.stdlib.add_logger_name,
            structlog.processors.TimeStamper(fmt="iso", utc=True, key="ts"),
            structlog.processors.StackInfoRenderer(),
            structlog.processors.format_exc_info,
            structlog.processors.JSONRenderer(sort_keys=True),
        ],
        wrapper_class=structlog.stdlib.BoundLogger,
        logger_factory=structlog.stdlib.LoggerFactory(),
        cache_logger_on_first_use=True,
    )


def get_logger(name: str | None = None) -> Any:
    if not _HAVE_STRUCTLOG:
        return logging.getLogger(name)
    return structlog.get_logger(name)


def bind_context(**fields: Any) -> None:
    """Bind request-scoped fields (request_id, mode, agent_id) into structlog context."""
    if not _HAVE_STRUCTLOG:
        return  # stdlib logging has no contextvars merge; no-op without structlog.
    structlog.contextvars.bind_contextvars(**fields)


def clear_context() -> None:
    if not _HAVE_STRUCTLOG:
        return
    structlog.contextvars.clear_contextvars()
