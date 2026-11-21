"""Shape a proxy reply for an MCP tool result.

FastMCP turns a returned list into one content block per item, so a client sees
N fragments instead of one JSON document. Wrapping lists as {"items": [...]}
keeps every tool result a single JSON object. Dicts and scalars pass through.
"""
from __future__ import annotations

from typing import Any


def shape(value: Any) -> Any:
    return {"items": value} if isinstance(value, list) else value
