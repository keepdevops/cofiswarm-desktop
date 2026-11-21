"""Read-only tools: they look at the stack and change nothing.

`plan_configure` POSTs, but to the dry-run route: it runs the configure checks
and spawns or kills nothing.
"""
from __future__ import annotations

import logging
from typing import Any

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

from ..compute.errors import to_tool_error
from ..compute.schemas import ConfigureInput, LogsInput
from ..data.stack_client import StackClient
from .result_shape import shape

logger = logging.getLogger(__name__)

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)

# name -> (GET path, description). Each is a plain passthrough of the proxy reply.
SIMPLE_GETS: dict[str, tuple[str, str]] = {
    "list_models": ("/api/models", "List the models on disk that the stack can serve."),
    "get_roster": ("/api/swarm-config", "Show the current agent roster (swarm-config)."),
    "configure_status": ("/api/configure/status", "Show whether a configure is running and its last result."),
    "engine_health": ("/api/health/agents", "Health of each agent's inference engine."),
    "swarm_status": ("/api/swarm/status", "Which engines and services are up."),
    "memory": ("/api/memory", "Host and GPU memory, and the proxy's memory budget."),
    "pressure": ("/api/pressure", "Memory and KV-cache pressure per engine."),
    "kv_slots": ("/api/kv/slots", "KV-cache slot usage per llama-server."),
}

# name -> (POST path, description). Each takes a roster and spawns or writes nothing
# (proxy_configure_plan.cpp). Add `autotune` (/api/configure/autotune) here once that
# route is on main-1.
DRY_RUNS: dict[str, tuple[str, str]] = {
    "plan_configure": ("/api/configure/plan",
                       "Dry-run a configure: checks the roster, groups ports and budgets memory, "
                       "and reports the plan without spawning anything."),
}


def _passthrough(client: StackClient, name: str, path: str):
    async def tool() -> Any:
        try:
            return shape(await client.get_json(path))
        except Exception as exc:  # every failure becomes a logged ToolError
            raise to_tool_error(exc, action=name.replace("_", " ")) from exc
    tool.__name__ = name
    return tool


def register_read_tools(mcp: FastMCP, client: StackClient) -> None:
    for name, (path, description) in SIMPLE_GETS.items():
        mcp.tool(name=name, description=description, annotations=READ_ONLY)(
            _passthrough(client, name, path))

    @mcp.tool(name="list_modes", annotations=READ_ONLY,
              description="List the orchestration modes and the active one.")
    async def list_modes() -> Any:
        try:
            return {"modes": shape(await client.get_json("/api/modes")),
                    "active": shape(await client.get_json("/api/modes/active"))}
        except Exception as exc:
            raise to_tool_error(exc, action="list modes") from exc

    @mcp.tool(name="get_logs", annotations=READ_ONLY,
              description=("Recent log lines for the engines on the given ports "
                           "(see swarm_status or get_roster for an agent's port)."))
    async def get_logs(ports: list[int]) -> Any:
        try:
            args = LogsInput(ports=ports)
            params = {"ports": ",".join(str(p) for p in args.ports)}
            return shape(await client.get_json("/api/logs", params=params))
        except Exception as exc:
            raise to_tool_error(exc, action="read logs") from exc

    for name, (path, description) in DRY_RUNS.items():
        mcp.tool(name=name, description=description, annotations=READ_ONLY)(
            _dry_run(client, name, path))


def _dry_run(client: StackClient, name: str, path: str):
    async def tool(config: dict[str, Any]) -> Any:
        try:
            args = ConfigureInput(config=config)
            return shape(await client.post_json(path, args.config))
        except Exception as exc:
            raise to_tool_error(exc, action=name.replace("_", " ")) from exc
    tool.__name__ = name
    return tool
