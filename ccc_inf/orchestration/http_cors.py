"""CORS for the local aiohttp sidecars. One policy, three processes."""
from __future__ import annotations

from typing import Any

from aiohttp import web


def apply_cors(resp: web.StreamResponse, *, methods: str = "GET, POST, OPTIONS") -> web.StreamResponse:
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Methods"] = methods
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    return resp


def cors_middleware(methods: str = "GET, POST, OPTIONS"):
    @web.middleware
    async def cors_mw(request: web.Request, handler: Any) -> web.StreamResponse:
        if request.method == "OPTIONS":
            return apply_cors(web.Response(status=204), methods=methods)
        try:
            resp = await handler(request)
        except web.HTTPException as exc:
            apply_cors(exc, methods=methods)
            raise
        return apply_cors(resp, methods=methods)

    return cors_mw
