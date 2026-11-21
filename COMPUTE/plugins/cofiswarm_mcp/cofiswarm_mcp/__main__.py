"""Entry point: `python -m cofiswarm_mcp --proxy-url URL` (or the `cofiswarm-mcp` script).

stdout carries the MCP protocol, so everything else, logging included, goes to
stderr. The proxy URL has no default here: the plugin does not repeat stack port
numbers. `brewctl mcp` resolves the port and passes it.
"""
from __future__ import annotations

import argparse
import asyncio
import logging
import os
import sys
from typing import Mapping

from .compute.write_gate import writes_allowed
from .data.stack_client import StackClient
from .server import build_server

logger = logging.getLogger("cofiswarm_mcp")


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="cofiswarm-mcp",
                                description="MCP server (stdio) for the local Cofiswarm Desktop stack.")
    p.add_argument("--proxy-url", required=True,
                   help="Cofiswarm proxy base URL, e.g. http://127.0.0.1:3002")
    return p


async def _serve(proxy_url: str, allow_write: bool) -> None:
    client = StackClient(proxy_url)
    try:
        await build_server(client, allow_write=allow_write).run_stdio_async()
    finally:
        await client.close()


def main(argv: list[str] | None = None, env: Mapping[str, str] | None = None) -> int:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO,
                        format="%(levelname)s %(name)s %(message)s")
    args = _parser().parse_args(argv)
    allow_write = writes_allowed(os.environ if env is None else env)
    logger.info("cofiswarm-mcp: proxy=%s writes=%s", args.proxy_url, "on" if allow_write else "off")
    try:
        asyncio.run(_serve(args.proxy_url, allow_write))
    except KeyboardInterrupt:
        logger.info("cofiswarm-mcp: interrupted")
    except Exception:
        logger.exception("cofiswarm-mcp: server stopped on an error")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
