"""HTTP sidecar exposing per-session file operations to the CodeMirror editor.

Endpoints (all JSON, all CORS *):
    GET  /health                     — liveness + sessions root
    POST /api/session/files/list     — list a directory in the session workspace
    POST /api/session/files/read     — read a file into the editor
    POST /api/session/files/write    — write editor contents back to disk
    POST /api/session/files/copy     — copy a file or directory tree

A browser cannot touch the filesystem, so this sidecar is the editor's hands.
Each request is Pydantic-validated (models.py) then executed against a
SessionWorkspace (session.py) confined to <COFISWARM_SESSIONS_DIR>/<id>/workspace.

Pattern lifted from orchestration/rag/service.py: CORS middleware, loud errors,
app-factory + main(). CLAUDE.md §1: keep this file under 300 LOC. §2: no silent
failures — every except logs and raises an HTTP error.
"""
from __future__ import annotations

import logging
import os
from typing import Any, Callable

from aiohttp import web
from pydantic import BaseModel, ValidationError

from .models import (
    CopyRequest,
    ListDirRequest,
    ReadFileRequest,
    WriteFileRequest,
)
from .session import MAX_FILE_BYTES, SessionWorkspace, _workspace_root

logger = logging.getLogger(__name__)

_DEFAULT_PORT = int(os.environ.get("FILES_SIDECAR_PORT", "8002"))
# Headroom over MAX_FILE_BYTES for JSON envelope + escaping.
_CLIENT_MAX = MAX_FILE_BYTES + 1024 * 1024


def _cors(resp: web.StreamResponse) -> web.StreamResponse:
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    return resp


@web.middleware
async def cors_mw(request: web.Request, handler: Any) -> web.StreamResponse:
    if request.method == "OPTIONS":
        return _cors(web.Response(status=204))
    try:
        resp = await handler(request)
    except web.HTTPException as exc:
        _cors(exc)
        raise
    return _cors(resp)


async def _parse(request: web.Request, model: type[BaseModel]) -> BaseModel:
    """Read the JSON body and validate it, turning every failure into a 400.

    Validation errors are the expected, client-correctable case, so we log at
    info and return a structured reason rather than a 500.
    """
    try:
        body = await request.json()
    except Exception as exc:
        logger.error("files: invalid JSON body: %s", exc)
        raise web.HTTPBadRequest(reason="invalid JSON body")
    try:
        return model.model_validate(body)
    except ValidationError as exc:
        logger.info("files: %s rejected: %s", model.__name__, exc)
        raise web.HTTPBadRequest(reason=f"invalid request: {exc.errors()}")


# Map workspace exceptions to HTTP status codes. ValueError covers both the
# Pydantic-adjacent guards and the _resolve escape block (treated as 400 — a
# bad client path, not a server fault).
_STATUS: dict[type[Exception], Callable[[str], web.HTTPException]] = {
    FileNotFoundError: lambda m: web.HTTPNotFound(reason=m),
    NotADirectoryError: lambda m: web.HTTPBadRequest(reason=m),
    ValueError: lambda m: web.HTTPBadRequest(reason=m),
}


def _run(fn: Callable[[], BaseModel]) -> web.Response:
    try:
        result = fn()
    except tuple(_STATUS) as exc:
        logger.error("files: op failed: %s", exc)
        raise _STATUS[type(exc)](str(exc))
    except Exception as exc:  # pragma: no cover - unexpected disk/OS error
        logger.error("files: unexpected op error: %s", exc)
        raise web.HTTPInternalServerError(reason=str(exc))
    return web.json_response(result.model_dump())


async def handle_health(request: web.Request) -> web.Response:
    return web.json_response({"ok": True, "sessions_root": str(_workspace_root())})


async def handle_list(request: web.Request) -> web.Response:
    req: ListDirRequest = await _parse(request, ListDirRequest)  # type: ignore[assignment]
    ws = SessionWorkspace(session_id=req.session_id)
    return _run(lambda: ws.list_dir(req.path))


async def handle_read(request: web.Request) -> web.Response:
    req: ReadFileRequest = await _parse(request, ReadFileRequest)  # type: ignore[assignment]
    ws = SessionWorkspace(session_id=req.session_id)
    return _run(lambda: ws.read_file(req.path))


async def handle_write(request: web.Request) -> web.Response:
    req: WriteFileRequest = await _parse(request, WriteFileRequest)  # type: ignore[assignment]
    ws = SessionWorkspace(session_id=req.session_id)
    return _run(lambda: ws.write_file(req.path, req.content))


async def handle_copy(request: web.Request) -> web.Response:
    req: CopyRequest = await _parse(request, CopyRequest)  # type: ignore[assignment]
    ws = SessionWorkspace(session_id=req.session_id)
    return _run(lambda: ws.copy(req.src, req.dst))


def make_files_app() -> web.Application:
    app = web.Application(middlewares=[cors_mw], client_max_size=_CLIENT_MAX)
    register_files_routes(app)
    return app


def register_files_routes(app: web.Application) -> None:
    app.router.add_get("/health", handle_health)
    app.router.add_post("/api/session/files/list", handle_list)
    app.router.add_post("/api/session/files/read", handle_read)
    app.router.add_post("/api/session/files/write", handle_write)
    app.router.add_post("/api/session/files/copy", handle_copy)


def main() -> None:
    import argparse

    logging.basicConfig(
        level=os.environ.get("FILES_SIDECAR_LOG", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    p = argparse.ArgumentParser(prog="files-sidecar")
    p.add_argument("--host", default=os.environ.get("FILES_SIDECAR_HOST", "127.0.0.1"))
    p.add_argument("--port", type=int, default=_DEFAULT_PORT)
    args = p.parse_args()
    logger.info("files-sidecar: starting on %s:%d (root=%s)",
                args.host, args.port, _workspace_root())
    web.run_app(make_files_app(), host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
