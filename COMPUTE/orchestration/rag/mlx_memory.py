"""MLX allocator reading from this process.

mlx.metal memory is per process. The embedder is the process that holds the
model, so only the RAG sidecar calls this. A queue reading from another
process would stay at zero while the weights sit here.
"""
from __future__ import annotations

import logging

from aiohttp import web

from orchestration.stack_ports import stack_port

logger = logging.getLogger(__name__)

_logged = False


def _fail(msg: str) -> None:
    global _logged
    if _logged:
        return
    logger.error("mlx memory: %s", msg)
    _logged = True


def snapshot() -> dict | None:
    """Active bytes over the device working set, or None when MLX cannot be read."""
    global _logged
    try:
        import mlx.core as mx
    except ImportError as exc:
        _fail(f"mlx is not installed ({exc})")
        return None
    metal = getattr(mx, "metal", None)
    if metal is None or not metal.is_available():
        _fail("Metal is not available")
        return None
    try:
        info = mx.device_info()
        limit = int(info.get("max_recommended_working_set_size") or 0)
        active = int(mx.get_active_memory())
        cache = int(mx.get_cache_memory())
        peak = int(mx.get_peak_memory())
    except Exception as exc:  # a probe must not take down the sidecar
        _fail(f"cannot read the allocator ({exc})")
        return None
    if limit <= 0:
        _fail("device reported no working-set limit")
        return None
    if _logged:
        logger.info("mlx memory: reading again")
        _logged = False
    usage = max(0.0, min(1.0, active / limit))
    return {
        "ok": True,
        "backend": "mlx",
        "source": "embedder",
        "names": ["embedder"],
        "usage": usage,
        "active_bytes": active,
        "cache_bytes": cache,
        "peak_bytes": peak,
        "limit_bytes": limit,
    }


async def handle_mlx(request: web.Request) -> web.Response:
    """GET /mlx — this process's MLX memory. Other embedders have nothing to report."""
    name = request.app["embedder_name"]
    if name != "mlx":
        return web.json_response({"ok": False, "backend": name})
    reading = snapshot()
    if reading is None:
        return web.json_response({"ok": False, "backend": "mlx"}, status=503)
    reading["port"] = stack_port("RAG_INGEST_PORT")
    return web.json_response(reading)
