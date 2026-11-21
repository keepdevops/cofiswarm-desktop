"""Write tools: they change the running stack. Registered only with --allow-write.

They call the same routes the UI does, so the proxy's own gates still decide:
409 while another configure runs, 422 when the roster does not fit memory, 400
for a bad backend. Engine kills stay ownership-gated inside the proxy.
"""
from __future__ import annotations

import logging
from typing import Any

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

from ..compute.errors import to_tool_error
from ..compute.schemas import ConfigureInput, SetModeInput
from ..data.stack_client import StackClient
from .result_shape import shape

logger = logging.getLogger(__name__)

DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=False)
GENTLE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True,
                         openWorldHint=False)


async def _post(client: StackClient, path: str, body: dict, action: str) -> Any:
    try:
        logger.info("write tool: %s (POST %s)", action, path)
        return shape(await client.post_json(path, body))
    except Exception as exc:
        raise to_tool_error(exc, action=action) from exc


def register_write_tools(mcp: FastMCP, client: StackClient) -> None:
    @mcp.tool(name="configure", annotations=DESTRUCTIVE,
              description=("Apply a roster: respawns the engines whose settings changed. "
                           "Run plan_configure first to see what it will do."))
    async def configure(config: dict[str, Any]) -> Any:
        try:
            args = ConfigureInput(config=config)
        except Exception as exc:
            raise to_tool_error(exc, action="configure") from exc
        return await _post(client, "/api/configure", args.config, "configure")

    @mcp.tool(name="set_mode", annotations=GENTLE,
              description="Switch the active orchestration mode (see list_modes).")
    async def set_mode(mode: str) -> Any:
        try:
            args = SetModeInput(mode=mode)
        except Exception as exc:
            raise to_tool_error(exc, action="set mode") from exc
        return await _post(client, "/api/modes/active", {"mode": args.mode}, "set mode")

    @mcp.tool(name="clear_cache", annotations=DESTRUCTIVE,
              description="Clear the engines' KV and response caches.")
    async def clear_cache() -> Any:
        return await _post(client, "/api/clear-cache", {}, "clear cache")

    @mcp.tool(name="shutdown_swarm", annotations=DESTRUCTIVE,
              description="Stop the coordinator and every engine this stack owns (RAG stays up).")
    async def shutdown_swarm() -> Any:
        return await _post(client, "/api/shutdown-swarm", {}, "shut down the swarm")
