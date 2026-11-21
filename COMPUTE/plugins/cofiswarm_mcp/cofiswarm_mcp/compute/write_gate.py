"""Write tools exist only when MATRIX_MCP_ALLOW_WRITE is exactly "1"."""
from __future__ import annotations

import logging
from typing import Mapping

logger = logging.getLogger(__name__)

WRITE_ENV = "MATRIX_MCP_ALLOW_WRITE"


def writes_allowed(env: Mapping[str, str]) -> bool:
    raw = env.get(WRITE_ENV)
    if raw not in (None, "", "0", "1"):
        logger.warning("%s=%r is not \"1\"; write tools stay off", WRITE_ENV, raw)
    return raw == "1"
