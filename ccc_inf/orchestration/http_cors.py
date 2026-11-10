"""The origin rule for the local aiohttp services (RAG, orchestrate sidecar).

Mirrors ccc_code/cpp/yyyyy/cpp_core/src/origin_gate.h; keep the two in step.
They used to answer Access-Control-Allow-Origin: * and never looked at Origin
or Host, so any page the user visited could read RAG or run a swarm through
their own browser (a text/plain POST needs no preflight), and a DNS-rebound
domain could do the same from its own origin.

- A request with an Origin must come from the UI: http://localhost:<ui> or
  http://127.0.0.1:<ui>, plus any in MATRIX_ALLOWED_ORIGINS (comma list).
  Requests without one (curl, brewctl, service-to-service) pass.
- While the services bind to loopback, Host must be loopback too. A
  non-loopback MATRIX_BIND_HOST is the explicit network opt-in, where LAN
  clients use the LAN name, so the Host check is off there.
Refusals are a logged 403 before any handler runs; an allowed origin is
echoed back instead of "*".
"""
from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from typing import Any, Mapping

from aiohttp import web

from .stack_ports import stack_port

logger = logging.getLogger(__name__)

_LOOPBACK = {"localhost", "127.0.0.1", "::1", "[::1]"}


def _host_name(host: str) -> str:
    if host.startswith("["):
        close = host.find("]")
        return host if close < 0 else host[: close + 1]
    return host.split(":", 1)[0]


@dataclass(frozen=True)
class Policy:
    origins: frozenset[str]
    check_host: bool

    @classmethod
    def make(cls, ui_port: int, extra_csv: str, bind_host: str) -> "Policy":
        origins = {f"http://localhost:{ui_port}", f"http://127.0.0.1:{ui_port}"}
        origins.update(o.strip() for o in extra_csv.split(",") if o.strip())
        return cls(frozenset(origins), bool(bind_host) and bind_host in _LOOPBACK)

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "Policy":
        src = os.environ if env is None else env
        # An unset bind host means 0.0.0.0, matching the C++ binaries.
        return cls.make(stack_port("MATRIX_UI_PORT", src),
                        src.get("MATRIX_ALLOWED_ORIGINS", ""),
                        src.get("MATRIX_BIND_HOST") or "0.0.0.0")

    def refusal(self, origin: str, host: str) -> str:
        """Empty when the request may proceed; otherwise why it was refused."""
        if origin and origin not in self.origins:
            return f"origin '{origin}' is not this app's UI"
        if self.check_host and _host_name(host) not in _LOOPBACK:
            return f"host '{host}' is not this machine (loopback only)"
        return ""


def apply_cors(resp: web.StreamResponse, request: web.Request, *,
               methods: str = "GET, POST, OPTIONS") -> web.StreamResponse:
    """Echo an allowed Origin. Call before prepare() on a streaming response."""
    origin = request.headers.get("Origin", "")
    if origin:
        resp.headers["Access-Control-Allow-Origin"] = origin
        resp.headers["Vary"] = "Origin"
        resp.headers["Access-Control-Allow-Methods"] = methods
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    return resp


def cors_middleware(methods: str = "GET, POST, OPTIONS", *, service: str = "sidecar",
                    policy: Policy | None = None):
    pol = policy or Policy.from_env()
    logger.info("[%s] origin rule: %d UI origin(s), host check %s", service, len(pol.origins),
                "on" if pol.check_host else "off (non-loopback bind)")

    @web.middleware
    async def cors_mw(request: web.Request, handler: Any) -> web.StreamResponse:
        why = pol.refusal(request.headers.get("Origin", ""), request.headers.get("Host", ""))
        if why:
            logger.error("[%s] refused %s %s: %s", service, request.method, request.path, why)
            return web.json_response({"error": "request refused: not from this app's UI"}, status=403)
        if request.method == "OPTIONS":
            return apply_cors(web.Response(status=204), request, methods=methods)
        try:
            resp = await handler(request)
        except web.HTTPException as exc:
            apply_cors(exc, request, methods=methods)
            raise
        if not resp.prepared:
            apply_cors(resp, request, methods=methods)
        return resp

    return cors_mw
