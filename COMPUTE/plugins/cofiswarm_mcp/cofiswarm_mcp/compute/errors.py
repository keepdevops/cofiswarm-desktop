"""Turn a failed proxy call into a ToolError a model (and a person) can act on.

Every path logs: the MCP client shows the message, stderr keeps the record.
"""
from __future__ import annotations

import logging

from mcp.server.fastmcp.exceptions import ToolError
from pydantic import ValidationError

from ..data.stack_client import StackHttpError, StackStreamBroken, StackTimeout, StackUnreachable

logger = logging.getLogger(__name__)


def to_tool_error(exc: Exception, *, action: str) -> ToolError:
    if isinstance(exc, StackUnreachable):
        msg = (f"Could not {action}: Cofiswarm proxy not reachable at {exc.base_url}. "
               "Start the stack with `brewctl up`.")
    elif isinstance(exc, StackTimeout):
        msg = (f"Could not {action}: the Cofiswarm proxy did not answer {exc.path} within "
               f"{exc.seconds:g} s. The proxy or coordinator may be wedged; check `get_logs`.")
    elif isinstance(exc, StackStreamBroken):
        msg = f"Could not {action}: {exc}"
    elif isinstance(exc, StackHttpError):
        if exc.status == 409:
            msg = f"Could not {action}: a configure is already in progress. Wait for it and retry."
        elif exc.status == 422:
            msg = f"Could not {action}: the proxy rejected it: {exc.detail}"
        elif exc.status == 400:
            msg = f"Could not {action}: invalid request: {exc.detail}"
        else:
            msg = f"Could not {action}: HTTP {exc.status} from {exc.path}: {exc.detail}"
    elif isinstance(exc, ValidationError):
        problems = "; ".join(f"{'.'.join(map(str, e['loc'])) or 'input'}: {e['msg']}"
                             for e in exc.errors())
        msg = f"Could not {action}: invalid arguments: {problems}"
    else:
        msg = f"Could not {action}: unexpected {type(exc).__name__}: {exc}"
    logger.error("%s", msg, exc_info=not isinstance(exc, (StackUnreachable, StackTimeout, StackStreamBroken,
                                                   StackHttpError, ValidationError)))
    return ToolError(msg)
