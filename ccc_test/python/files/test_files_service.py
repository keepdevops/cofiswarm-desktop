"""Tests for the session file workspace sidecar (orchestration/files).

Covers the HTTP boundary (Pydantic validation → status codes) and the
SessionWorkspace sandbox (traversal containment, roundtrip, copy, isolation).
Mirrors the RAG endpoint test style: asyncio.run + TestClient(TestServer()).
Each test gets its own MATRIX_SESSIONS_DIR so workspaces never collide.
"""
from __future__ import annotations

import _paths  # noqa: E402  (ccc_test/python/_paths.py)
import asyncio
import os
import sys
import tempfile
from pathlib import Path

REPO = _paths.YYYYY
sys.path.insert(0, str(REPO))

from aiohttp.test_utils import TestClient, TestServer  # noqa: E402
from orchestration.files.service import make_files_app  # noqa: E402
from orchestration.files.session import SessionWorkspace  # noqa: E402


def _fresh_root():
    d = tempfile.mkdtemp(prefix="files-test-")
    os.environ["MATRIX_SESSIONS_DIR"] = d
    return d


async def _post(path: str, payload: dict) -> tuple[int, object]:
    app = make_files_app()
    async with TestClient(TestServer(app)) as cli:
        resp = await cli.post(path, json=payload)
        ct = resp.headers.get("Content-Type", "")
        body = await resp.json() if "application/json" in ct else await resp.text()
        return resp.status, body


# --- HTTP boundary -----------------------------------------------------------

def test_health_ok():
    _fresh_root()

    async def run():
        app = make_files_app()
        async with TestClient(TestServer(app)) as cli:
            r = await cli.get("/health")
            return r.status, await r.json()

    status, body = asyncio.run(run())
    assert status == 200 and body["ok"] is True


def test_write_then_read_roundtrip_and_language():
    _fresh_root()
    w = asyncio.run(_post("/api/session/files/write",
                          {"session_id": "s1", "path": "src/main.py", "content": "x=1\n"}))
    assert w[0] == 200 and w[1]["bytes"] == 4
    status, body = asyncio.run(_post("/api/session/files/read",
                                     {"session_id": "s1", "path": "src/main.py"}))
    assert status == 200
    assert body["content"] == "x=1\n"
    assert body["language"] == "python"


def test_list_sorts_dirs_first():
    _fresh_root()
    asyncio.run(_post("/api/session/files/write",
                      {"session_id": "s1", "path": "z.txt", "content": "a"}))
    asyncio.run(_post("/api/session/files/write",
                      {"session_id": "s1", "path": "dir/inner.txt", "content": "b"}))
    status, body = asyncio.run(_post("/api/session/files/list",
                                     {"session_id": "s1", "path": ""}))
    assert status == 200
    names = [(e["name"], e["is_dir"]) for e in body["entries"]]
    assert names == [("dir", True), ("z.txt", False)]


def test_copy_file_and_tree():
    _fresh_root()
    asyncio.run(_post("/api/session/files/write",
                      {"session_id": "s1", "path": "a/one.py", "content": "1"}))
    fc = asyncio.run(_post("/api/session/files/copy",
                           {"session_id": "s1", "src": "a/one.py", "dst": "b/one.py"}))
    assert fc[0] == 200 and fc[1]["is_dir"] is False
    dc = asyncio.run(_post("/api/session/files/copy",
                           {"session_id": "s1", "src": "a", "dst": "c"}))
    assert dc[0] == 200 and dc[1]["is_dir"] is True
    r = asyncio.run(_post("/api/session/files/read",
                          {"session_id": "s1", "path": "c/one.py"}))
    assert r[0] == 200 and r[1]["content"] == "1"


def test_traversal_path_rejected_400():
    _fresh_root()
    status, _ = asyncio.run(_post("/api/session/files/read",
                                  {"session_id": "s1", "path": "../escape"}))
    assert status == 400


def test_absolute_path_rejected_400():
    _fresh_root()
    status, _ = asyncio.run(_post("/api/session/files/read",
                                  {"session_id": "s1", "path": "/etc/passwd"}))
    assert status == 400


def test_missing_session_id_rejected_400():
    _fresh_root()
    status, _ = asyncio.run(_post("/api/session/files/read",
                                  {"path": "x.py"}))
    assert status == 400


def test_missing_file_returns_404():
    _fresh_root()
    status, _ = asyncio.run(_post("/api/session/files/read",
                                  {"session_id": "s1", "path": "nope.txt"}))
    assert status == 404


# --- SessionWorkspace unit ---------------------------------------------------

def test_resolve_blocks_escape():
    _fresh_root()
    ws = SessionWorkspace(session_id="s1")
    try:
        ws._resolve("../../etc/passwd")
        assert False, "escape not blocked"
    except ValueError:
        pass


def test_sessions_are_isolated():
    _fresh_root()
    a = SessionWorkspace(session_id="alpha")
    b = SessionWorkspace(session_id="beta")
    a.write_file("secret.txt", "top")
    assert a.root != b.root
    try:
        b.read_file("secret.txt")
        assert False, "beta should not see alpha's file"
    except FileNotFoundError:
        pass
