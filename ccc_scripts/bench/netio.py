"""Minimal blocking HTTP + SSE client for the benchmark harness.

Deliberately stdlib-only (`http.client`). The harness has to run under whatever
interpreter is serving the stack — `vllm-env` for the control plane, but also a
bare `python3` when someone benchmarks a llama-server without activating
anything — so a `requests` dependency would be one more way for a benchmark to
fail before it measures anything.

The one subtlety here is `read1` in `sse_events`: `HTTPResponse.read(n)` blocks
until it has accumulated n bytes, which silently collapses time-to-first-token
into total wall time. `read1` returns as soon as any bytes land, which is the
whole point of a streaming benchmark.

AIR-GAPPED: this is the only module in the package that opens a socket, and
`_check_loopback` below is the single chokepoint every connection passes
through. A host that does not resolve to a loopback address raises
`NonLoopbackError` *before* `connect()` is called, so the harness cannot reach
off-box even if a config file or CLI flag says otherwise. Combined with the
stdlib-only rule (no pip install, therefore no package-index fetch at any point)
the module has no egress path at all.
"""
from __future__ import annotations

import http.client
import ipaddress
import json
import logging
import socket
import time
from typing import Any, Iterator

logger = logging.getLogger(__name__)


class HttpError(RuntimeError):
    """Non-2xx response, surfaced rather than swallowed into a zeroed metric."""


class NonLoopbackError(RuntimeError):
    """A target resolved off the loopback interface — refused, not attempted.

    Raised rather than warned. A benchmark that quietly fell back to localhost
    after being pointed elsewhere would report numbers for the wrong machine,
    and one that quietly connected off-box would break the air-gap this harness
    is required to preserve.
    """


def _check_loopback(host: str) -> None:
    """Refuse any host that does not resolve exclusively to a loopback address.

    Resolution is done here, not left to `http.client`, so that a hostname
    pointing off-box is rejected before a socket is opened. Every address the
    name resolves to must be loopback: a name with both 127.0.0.1 and a routable
    address would otherwise be a way through, depending on resolver ordering.
    """
    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        # Unresolvable is not automatically safe, so it is refused too.
        raise NonLoopbackError(
            f"refusing {host!r}: cannot resolve it to verify it is loopback ({exc})"
        ) from exc
    if not infos:
        raise NonLoopbackError(f"refusing {host!r}: name resolved to no addresses")
    for info in infos:
        addr = info[4][0]
        try:
            parsed = ipaddress.ip_address(addr.split("%", 1)[0])
        except ValueError as exc:
            raise NonLoopbackError(
                f"refusing {host!r}: unparseable address {addr!r} ({exc})"
            ) from exc
        if not parsed.is_loopback:
            raise NonLoopbackError(
                f"refusing {host!r}: resolves to non-loopback address {addr}. "
                "This harness is air-gapped by construction and only benchmarks "
                "services on this machine."
            )


def _conn(host: str, port: int, timeout: float) -> http.client.HTTPConnection:
    _check_loopback(host)
    return http.client.HTTPConnection(host, port, timeout=timeout)


def request(host: str, port: int, method: str, path: str,
            body: Any = None, timeout: float = 30.0) -> tuple[int, str]:
    """One request/response round trip. Returns (status, body_text)."""
    payload = json.dumps(body) if body is not None else None
    headers = {"Content-Type": "application/json"} if payload else {}
    conn = _conn(host, port, timeout)
    try:
        conn.request(method, path, payload, headers)
        resp = conn.getresponse()
        return resp.status, resp.read().decode("utf-8", "replace")
    finally:
        conn.close()


def get_json(host: str, port: int, path: str,
             timeout: float = 10.0) -> Any:
    status, text = request(host, port, "GET", path, timeout=timeout)
    if status != 200:
        raise HttpError(f"GET {host}:{port}{path} -> HTTP {status}: {text[:200]}")
    try:
        return json.loads(text)
    except json.JSONDecodeError as exc:
        raise HttpError(
            f"GET {host}:{port}{path} returned non-JSON: {exc}; body={text[:200]}"
        ) from exc


def post_json(host: str, port: int, path: str, body: Any,
              timeout: float = 30.0) -> Any:
    status, text = request(host, port, "POST", path, body, timeout=timeout)
    if status != 200:
        raise HttpError(f"POST {host}:{port}{path} -> HTTP {status}: {text[:200]}")
    return json.loads(text)


def get_text(host: str, port: int, path: str,
             timeout: float = 10.0) -> str:
    """Plain-text GET (Prometheus /metrics). Empty string on any failure.

    Metrics scraping is strictly supplementary — a server without /metrics still
    yields valid latency numbers — so this one path degrades instead of raising,
    and says so in the log.
    """
    try:
        status, text = request(host, port, "GET", path, timeout=timeout)
    except OSError as exc:
        logger.warning("metrics scrape %s:%s%s failed: %s", host, port, path, exc)
        return ""
    if status != 200:
        logger.warning("metrics scrape %s:%s%s -> HTTP %s", host, port, path, status)
        return ""
    return text


def probe(host: str, port: int, path: str = "/health",
          timeout: float = 3.0) -> bool:
    """Is something answering on this port? Used for pre-flight, never for timing."""
    try:
        status, _ = request(host, port, "GET", path, timeout=timeout)
    except OSError:
        return False
    return status < 500


def sse_events(host: str, port: int, path: str, body: Any,
               timeout: float = 600.0) -> Iterator[tuple[float, str, str]]:
    """Stream an SSE response, yielding (elapsed_s, event_name, data_payload).

    `elapsed_s` is measured from just before the request is written, so the first
    yielded tuple is a usable time-to-first-byte for that event type.

    Frames without an explicit `event:` line yield event name "message", which is
    what OpenAI-compatible `/v1/chat/completions` streams emit.
    """
    payload = json.dumps(body)
    headers = {"Content-Type": "application/json", "Accept": "text/event-stream"}
    conn = _conn(host, port, timeout)
    start = time.perf_counter()
    try:
        conn.request("POST", path, payload, headers)
        resp = conn.getresponse()
        if resp.status != 200:
            detail = resp.read().decode("utf-8", "replace")[:200]
            raise HttpError(f"POST {host}:{port}{path} -> HTTP {resp.status}: {detail}")

        buf = b""
        event = "message"
        while True:
            chunk = resp.read1(8192)
            if not chunk:
                break
            buf += chunk
            while b"\n\n" in buf:
                raw, buf = buf.split(b"\n\n", 1)
                event = "message"
                for line in raw.decode("utf-8", "replace").split("\n"):
                    if line.startswith("event:"):
                        event = line[6:].strip()
                    elif line.startswith("data:"):
                        yield (time.perf_counter() - start, event, line[5:].lstrip())
    finally:
        conn.close()
