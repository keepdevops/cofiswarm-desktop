"""GET /api/orchestrate/pressure — this sidecar's MLX requests, for the UI's MLX CACHE bar.

Python modes call engines from here, not from the C++ coordinator, so the C++
/api/pressure (pressure_snapshot_mlx.cpp, fed by agent_inflight) reads 0 for an
MLX engine while a debate runs. This reports the sidecar's own per-port counter
(backend.get_pressure) in the same entry shape; the proxy forwards the route and
the UI merges both, the busier reading winning.

Only MLX ports: MlxBackend serves every engine in Python modes, but llama and
vLLM engines report real cache use themselves.
"""
from __future__ import annotations

import logging
from typing import Any

from aiohttp import web

from orchestration.orchestrate.backend import get_pressure

logger = logging.getLogger(__name__)

MLX_QUEUE_FULL = 4  # pressure_snapshot_mlx.cpp: usage = pending / (pending + 4)


def engine_of(cfg: Any) -> str:
    """Backend first, then engine, as configure reads them (UI Launch keeps a stale engine)."""
    for value in (getattr(cfg, "backend", None), getattr(cfg, "engine", None)):
        if isinstance(value, str) and value:
            return value
    return "llama"


def _is_mlx(cfg: Any) -> bool:
    return engine_of(cfg) == "mlx" or getattr(cfg, "coordinator", None) == "mlx"


def mlx_pressure_entries(swarm: dict[str, Any], inflight: dict[int, int]) -> list[dict[str, Any]]:
    """One entry per MLX port in the roster, agents in roster order, ports ascending."""
    names: dict[int, list[str]] = {}
    for agent_id, cfg in swarm.items():
        if not _is_mlx(cfg):
            continue
        if not isinstance(cfg.port, int) or cfg.port <= 0:
            logger.error("orchestrate pressure: MLX agent %s has no port; skipped", agent_id)
            continue
        names.setdefault(cfg.port, []).append(cfg.name)
    entries = []
    for port in sorted(names):
        pending = max(0, int(inflight.get(port, 0)))
        entries.append({
            "port": port, "names": names[port], "backend": "mlx", "ok": True,
            "usage": pending / (pending + MLX_QUEUE_FULL),
            "kv_used": None, "kv_total": None,
            "slots_busy": 1 if pending else 0, "slots_total": 1,
            "queue_depth": max(0, pending - 1), "pending": pending,
            "decode_rate_tps": None, "avg_request_secs": None, "expected_wait_secs": None,
        })
    return entries


async def handle_orchestrate_pressure(request: web.Request) -> web.Response:
    """Polled once a second: never fails the poll, so the bar degrades to the C++ reading."""
    try:
        entries = mlx_pressure_entries(request.app["roster"].swarm, get_pressure())
    except Exception:  # noqa: BLE001 — a bad roster must not break the bar
        logger.exception("orchestrate pressure: cannot build entries; answering []")
        entries = []
    return web.json_response(entries)
