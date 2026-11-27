"""MS-142: Orchestrate-only sidecar — thin aiohttp process for /api/orchestrate*.

Runs on ORCH_SIDECAR_PORT (default 3003). Handles map_reduce, speculative,
critic_debate, tree_of_thought modes. No mlx dependency; all agents speak
the OpenAI /v1/chat/completions HTTP API so MlxBackend works for any engine.

That last point is why this package is `orchestration.orchestrate` and not the
`orchestration.mlx_coordinator` it was called until Aug 2026: the name described
the decommissioned Python MLX coordinator, not this process, which serves llama
and vLLM rosters just as well. MlxBackend keeps its name because its documented
quirks (system prompt merged into the user turn, GET /v1/models as the health
probe) really are MLX's — it is merely OpenAI-compatible enough to reuse.

Started by brewctl launch; stopped by brewctl shutdown.
"""
from __future__ import annotations

import argparse
import asyncio
import logging
import os
from dataclasses import dataclass

from aiohttp import web

from orchestration.http_cors import cors_middleware
from orchestration.stack_ports import stack_port
from orchestration.manager import active_config_path, load_deployed_swarm, load_roster_file
from orchestration.orchestrate.backend import MlxBackend
from orchestration.orchestrate.service_orchestrate import register_orchestrate_routes

logger = logging.getLogger(__name__)

WRITE_RETRIES = 3
WRITE_RETRY_SECS = 0.1


# ---------------------------------------------------------------------------
# App factory
# ---------------------------------------------------------------------------

def _agent_port(agent_id: str, port: int) -> int:
    """Port from the swarm config. A missing port is a config error, not 8083."""
    if port:
        return port
    logger.error("agent %s has no port in swarm config", agent_id)
    raise RuntimeError(f"agent {agent_id} has no port in swarm config")


def _build_backends(swarm: dict) -> dict:
    """One MlxBackend per agent — works for any engine (llama/mlx speak same API).

    Keyed by agent_id, NOT by cfg.engine. Every agent in a llama roster has
    engine == "llama", so an engine-keyed dict collapsed all 13 into a single
    entry and the last one built won: every orchestrate agent then generated
    against that one port, so the reasoner never reached the 14B and every
    request inherited the wrong context size. Each agent carries its own port,
    system prompt and max_tokens, so each needs its own backend.
    """
    backends: dict[str, MlxBackend] = {}
    for agent_id, cfg in swarm.items():
        backends[agent_id] = MlxBackend(
            port=_agent_port(agent_id, cfg.port),
            agent_id=agent_id,
            system_prompt=cfg.system_prompt,
            max_tokens=cfg.max_tokens,
            **({} if cfg.temperature is None else {"temperature": cfg.temperature}),
        )
    return backends


@dataclass
class Roster:
    """What requests dispatch to. refresh_roster replaces its fields together."""
    swarm: dict
    backends: dict
    stamp: tuple[int, int] | None = None
    error: str | None = None  # the active config is unusable: refuse to dispatch


def _stamp(path) -> tuple[int, int] | None:
    try:
        st = os.stat(path)
    except FileNotFoundError:
        return None
    return (st.st_mtime_ns, st.st_size)


def load_startup_roster() -> Roster:
    """The active config if the proxy has written one, else swarm-config.json.

    The sidecar starts before the proxy, so this can be a previous session's
    file. refresh_roster replaces it as soon as a launch writes a new one.
    """
    path = active_config_path()
    stamp = _stamp(path)
    if stamp is not None:
        try:
            swarm = load_roster_file(path)
            roster = Roster(swarm, _build_backends(swarm), stamp)
            logger.info("orch-sidecar: loaded %d agents from %s", len(swarm), path)
            return roster
        except (OSError, ValueError, RuntimeError) as exc:
            logger.error("orch-sidecar: unusable %s: %s", path, exc)
    swarm = load_deployed_swarm()
    try:
        return Roster(swarm, _build_backends(swarm))
    except RuntimeError as exc:
        # swarm-config.json carries no ports; only the proxy's active config
        # does. Stay up and refuse requests: refresh_roster loads the active
        # config (and clears the error) as soon as the proxy writes it.
        logger.error("orch-sidecar: %s; waiting for the proxy to write %s", exc, path)
        return Roster(swarm, {}, error=f"{exc}; waiting for the proxy to write {path}")


async def refresh_roster(app) -> None:
    """Follow the active config. Each launch rewrites it; the proxy never tells us.

    The proxy does not write it atomically, so an unreadable file gets a few quick
    retries. If it stays unusable, `error` is set and requests fail with it, because
    dispatching on the old roster would silently run what the operator replaced.
    """
    current = app["roster"]
    path = active_config_path()
    for attempt in range(WRITE_RETRIES + 1):
        stamp = _stamp(path)
        if stamp is None or stamp == current.stamp:
            return
        try:
            swarm = load_roster_file(path)
            fresh = _build_backends(swarm)
            break
        except (OSError, ValueError, RuntimeError) as exc:
            current.error = f"unusable {path}: {exc}"
            if attempt == WRITE_RETRIES:
                logger.error("orch-sidecar: refusing requests, %s", current.error)
                return
            await asyncio.sleep(WRITE_RETRY_SECS)
    # Replace the attributes, not app["roster"]: a started aiohttp app is frozen.
    # A running request holds the old dicts, and closing a backend only ends its
    # session; those engines are gone or restarting after a launch anyway.
    replaced = current.backends
    current.swarm, current.backends, current.stamp, current.error = swarm, fresh, stamp, None
    logger.info("orch-sidecar: reloaded %d agents from %s", len(swarm), path)
    for backend in replaced.values():
        await backend.close()


@web.middleware
async def roster_middleware(request: web.Request, handler):
    await refresh_roster(request.app)
    if request.app["roster"].error:
        raise web.HTTPServiceUnavailable(text=request.app["roster"].error)
    return await handler(request)


def make_sidecar_app() -> web.Application:
    app = web.Application(middlewares=[cors_middleware(service="Orchestrate"), roster_middleware])

    async def on_startup(a: web.Application) -> None:
        # The DEPLOYED roster, not the stock DATA/config/agents/ one: those
        # disagree whenever a profile is active, and the sidecar must dial the
        # ports the proxy actually spawned.
        roster = load_startup_roster()
        if not roster.swarm:
            logger.error("orch-sidecar: no agents in the deployed roster")
            raise RuntimeError("no agents configured")
        a["roster"] = roster
        logger.info("orch-sidecar: loaded %d agents for orchestrate modes", len(roster.swarm))

    async def on_cleanup(a: web.Application) -> None:
        for backend in a["roster"].backends.values():
            await backend.close()

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    register_orchestrate_routes(app)
    return app


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def main() -> None:
    logging.basicConfig(
        level=os.environ.get("ORCH_SIDECAR_LOG", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    p = argparse.ArgumentParser(prog="orch-sidecar")
    p.add_argument("--host", default=os.environ.get("ORCH_SIDECAR_HOST", "127.0.0.1"))
    p.add_argument("--port", type=int, default=stack_port("ORCH_SIDECAR_PORT"))
    args = p.parse_args()
    logger.info("orch-sidecar: starting on %s:%d", args.host, args.port)
    web.run_app(make_sidecar_app(), host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
