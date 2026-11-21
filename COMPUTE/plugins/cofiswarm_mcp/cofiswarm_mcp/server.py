"""build_server: the one place the MCP surface is assembled.

Write tools are registered only when allowed, so a client that may not use them
never sees them listed.
"""
from __future__ import annotations

import logging

from mcp.server.fastmcp import FastMCP

from .data.stack_client import StackClient
from .presentation.resources import register_resources
from .presentation.tools_dispatch import register_dispatch_tool
from .presentation.tools_read import register_read_tools

logger = logging.getLogger(__name__)

INSTRUCTIONS = (
    "Cofiswarm Desktop: a local multi-agent LLM stack. Read tools inspect models, the roster, "
    "engine health and memory. `plan_configure` dry-runs a roster change. `dispatch` runs a "
    "prompt through the active mode. Write tools (configure, shutdown) appear only when the "
    "user started the server with --allow-write."
)


def build_server(client: StackClient, *, allow_write: bool) -> FastMCP:
    mcp = FastMCP("cofiswarm", instructions=INSTRUCTIONS, log_level="WARNING")
    register_read_tools(mcp, client)
    register_resources(mcp, client)
    register_dispatch_tool(mcp, client)
    if allow_write:
        from .presentation.tools_write import register_write_tools
        register_write_tools(mcp, client)
    logger.info("cofiswarm MCP server built (writes %s)", "on" if allow_write else "off")
    return mcp
