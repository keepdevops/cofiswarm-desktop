"""dispatch: run a prompt through the active mode and return each agent's answer.

Not write-gated: it runs inference (and may save history and RAG, as a UI prompt
does) but does not change the stack's engines or roster.
"""
from __future__ import annotations

import logging
from typing import Any

from mcp.server.fastmcp import Context, FastMCP
from mcp.server.fastmcp.exceptions import ToolError
from mcp.types import ToolAnnotations

from ..compute.dispatch_collect import STREAM_KEY, collect_stream
from ..compute.errors import to_tool_error
from ..compute.schemas import DispatchInput
from ..data.stack_client import StackClient

logger = logging.getLogger(__name__)

STREAM_PATH = "/api/architect/stream"
RUNS_INFERENCE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False)


def register_dispatch_tool(mcp: FastMCP, client: StackClient) -> None:
    @mcp.tool(name="dispatch", annotations=RUNS_INFERENCE,
              description=("Run a prompt through the active mode (see list_modes) and return each "
                           "agent's output, plus any errors (`errors._stream` for the stream "
                           "itself; `completed` is false if it did not finish). `session_id` "
                           "continues that session. Past `timeout_s` (default 600) the run is "
                           "stopped and its partial output returned."))
    async def dispatch(prompt: str, ctx: Context, session_id: str | None = None,
                       use_rag: bool = False, timeout_s: float = 600) -> Any:
        try:
            args = DispatchInput(prompt=prompt, session_id=session_id, use_rag=use_rag,
                                 timeout_s=timeout_s)
        except Exception as exc:
            raise to_tool_error(exc, action="dispatch") from exc
        body: dict[str, Any] = {"prompt": args.prompt, "use_rag": args.use_rag}
        if args.session_id:
            # The coordinator only builds the continuation when followup is true.
            body["session_id"] = args.session_id
            body["followup"] = True

        async def progress(done: int, agent: str) -> None:
            await ctx.report_progress(progress=done, message=f"{agent} done")

        try:
            result = await collect_stream(client.stream_sse(STREAM_PATH, body),
                                          timeout_s=args.timeout_s, on_progress=progress)
        except Exception as exc:
            raise to_tool_error(exc, action="dispatch") from exc
        if STREAM_KEY in result.errors and not result.outputs:
            msg = f"Could not dispatch: {result.errors[STREAM_KEY]}"
            logger.error("%s", msg)
            raise ToolError(msg)
        return result.model_dump()
