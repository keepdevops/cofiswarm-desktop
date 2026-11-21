"""StackClient: HTTP access to the Cofiswarm proxy, the plugin's only network code.

Every call goes through the proxy (127.0.0.1:3002 by default), which forwards the
routes it does not own to the coordinator. So the proxy's own gates (configure
409/422, backend 400, the origin rule) apply to everything the plugin does.
No Origin header is sent: the origin gate passes requests without one.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any, AsyncIterator

import aiohttp

logger = logging.getLogger(__name__)

DETAIL_MAX = 500
REQUEST_TIMEOUT_S = 30.0  # non-stream calls; a stream is bounded by dispatch's own timeout


class StackUnreachable(RuntimeError):
    """Nothing is listening at the proxy URL (the stack is down)."""

    def __init__(self, base_url: str, cause: str = "") -> None:
        super().__init__(f"Cofiswarm proxy not reachable at {base_url}" + (f": {cause}" if cause else ""))
        self.base_url = base_url


class StackTimeout(RuntimeError):
    """The proxy accepted the request but did not answer in time (wedged proxy or coordinator)."""

    def __init__(self, base_url: str, path: str, seconds: float) -> None:
        super().__init__(f"Cofiswarm proxy at {base_url} did not answer {path} within {seconds:g} s")
        self.base_url = base_url
        self.path = path
        self.seconds = seconds


class StackStreamBroken(RuntimeError):
    """A server-sent-event stream was cut off part way (dropped or truncated connection)."""

    def __init__(self, base_url: str, path: str, cause: str) -> None:
        super().__init__(f"stream {path} from {base_url} broke: {cause}")
        self.base_url = base_url
        self.path = path


class StackHttpError(RuntimeError):
    """The proxy answered with an HTTP error status."""

    def __init__(self, status: int, path: str, detail: str) -> None:
        super().__init__(f"HTTP {status} from {path}: {detail}")
        self.status = status
        self.path = path
        self.detail = detail


@dataclass(frozen=True)
class SseEvent:
    event: str
    data: dict | None  # None when the payload is not a JSON object (e.g. "[DONE]")
    raw: str


def _detail(text: str) -> str:
    """The body's `error` field when it is JSON, else the start of the text."""
    try:
        body = json.loads(text)
    except ValueError:
        return text[:DETAIL_MAX]
    if isinstance(body, dict) and isinstance(body.get("error"), str):
        return body["error"]
    return text[:DETAIL_MAX]


def _event(name: str, data_lines: list[str]) -> SseEvent:
    raw = "\n".join(data_lines)
    try:
        parsed = json.loads(raw)
    except ValueError:
        parsed = None
    return SseEvent(name or "message", parsed if isinstance(parsed, dict) else None, raw)


class StackClient:
    def __init__(self, base_url: str, *, connect_timeout_s: float = 3.0,
                 request_timeout_s: float = REQUEST_TIMEOUT_S,
                 session: aiohttp.ClientSession | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        # The session default has no total bound, so a stream can run for minutes.
        self._timeout = aiohttp.ClientTimeout(total=None, sock_connect=connect_timeout_s,
                                              connect=connect_timeout_s)
        self._request_timeout_s = request_timeout_s
        self._request_timeout = aiohttp.ClientTimeout(total=request_timeout_s,
                                                      sock_connect=connect_timeout_s,
                                                      connect=connect_timeout_s)
        self._session = session
        self._owns_session = session is None

    def _http(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession(timeout=self._timeout)
            self._owns_session = True
        return self._session

    async def _request(self, method: str, path: str, *, params: dict[str, str] | None = None,
                       body: dict | None = None) -> Any:
        url = self.base_url + path
        try:
            async with self._http().request(method, url, params=params, json=body,
                                            timeout=self._request_timeout) as resp:
                text = await resp.text()
                if resp.status >= 400:
                    err = StackHttpError(resp.status, path, _detail(text))
                    logger.error("%s %s -> %s", method, path, err)
                    raise err
        except aiohttp.ClientConnectorError as exc:
            logger.error("%s %s: proxy unreachable at %s: %s", method, path, self.base_url, exc)
            raise StackUnreachable(self.base_url, str(exc)) from exc
        except TimeoutError as exc:
            logger.error("%s %s: no answer from %s within %gs", method, path, self.base_url,
                         self._request_timeout_s)
            raise StackTimeout(self.base_url, path, self._request_timeout_s) from exc
        except (aiohttp.ServerDisconnectedError, aiohttp.ClientOSError,
                aiohttp.ClientPayloadError) as exc:
            logger.error("%s %s: proxy dropped the connection: %s", method, path, exc)
            raise StackUnreachable(self.base_url, f"connection dropped ({exc})") from exc
        try:
            return json.loads(text) if text else None
        except ValueError as exc:
            logger.error("%s %s: reply is not JSON: %r", method, path, text[:200])
            raise StackHttpError(resp.status, path, f"reply is not JSON: {text[:200]}") from exc

    async def get_json(self, path: str, params: dict[str, str] | None = None) -> Any:
        return await self._request("GET", path, params=params)

    async def post_json(self, path: str, body: dict) -> Any:
        return await self._request("POST", path, body=body)

    async def stream_sse(self, path: str, body: dict) -> AsyncIterator[SseEvent]:
        """POST path and yield its server-sent events until the stream ends."""
        url = self.base_url + path
        try:
            async with self._http().post(url, json=body) as resp:
                if resp.status >= 400:
                    err = StackHttpError(resp.status, path, _detail(await resp.text()))
                    logger.error("POST %s -> %s", path, err)
                    raise err
                name, data_lines = "", []
                async for raw_line in resp.content:
                    line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
                    if not line:
                        if data_lines:
                            yield _event(name, data_lines)
                        name, data_lines = "", []
                    elif line.startswith("event:"):
                        name = line[6:].strip()
                    elif line.startswith("data:"):
                        data_lines.append(line[5:].lstrip(" "))
                if data_lines:
                    yield _event(name, data_lines)
        except aiohttp.ClientConnectorError as exc:
            logger.error("POST %s: proxy unreachable at %s: %s", path, self.base_url, exc)
            raise StackUnreachable(self.base_url, str(exc)) from exc
        except aiohttp.ServerTimeoutError as exc:  # connect timeout, not dispatch's own deadline
            logger.error("POST %s: connect to %s timed out", path, self.base_url)
            raise StackUnreachable(self.base_url, "connect timed out") from exc
        except (aiohttp.ServerDisconnectedError, aiohttp.ClientOSError,
                aiohttp.ClientPayloadError) as exc:
            logger.error("POST %s: stream broke: %s", path, exc)
            raise StackStreamBroken(self.base_url, path, str(exc) or type(exc).__name__) from exc

    async def close(self) -> None:
        if self._owns_session and self._session is not None and not self._session.closed:
            await self._session.close()
