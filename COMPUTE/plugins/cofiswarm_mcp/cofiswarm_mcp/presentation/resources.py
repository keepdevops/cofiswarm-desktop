"""Read-only resources: the model list and the roster, as JSON documents."""
from __future__ import annotations

import json
import logging

from mcp.server.fastmcp import FastMCP

from ..compute.errors import to_tool_error
from ..data.stack_client import StackClient

logger = logging.getLogger(__name__)

RESOURCES: dict[str, tuple[str, str]] = {
    "cofiswarm://models": ("/api/models", "Models on disk that the stack can serve."),
    "cofiswarm://roster": ("/api/swarm-config", "The current agent roster."),
}


def _reader(client: StackClient, uri: str, path: str):
    async def read() -> str:
        try:
            return json.dumps(await client.get_json(path), indent=2)
        except Exception as exc:
            raise to_tool_error(exc, action=f"read {uri}") from exc
    read.__name__ = uri.split("://", 1)[1]
    return read


def register_resources(mcp: FastMCP, client: StackClient) -> None:
    for uri, (path, description) in RESOURCES.items():
        mcp.resource(uri, description=description, mime_type="application/json")(
            _reader(client, uri, path))
