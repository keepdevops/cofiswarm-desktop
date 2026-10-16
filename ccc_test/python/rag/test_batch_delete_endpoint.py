"""Tests for the POST /documents/batch-delete atomic multi-source delete endpoint."""
from __future__ import annotations

import _paths  # noqa: E402  (ccc_test/python/_paths.py)
import asyncio
import sys
from pathlib import Path

REPO = _paths.YYYYY
sys.path.insert(0, str(REPO))

from aiohttp.test_utils import TestClient, TestServer  # noqa: E402
from orchestration.rag.service import make_app  # noqa: E402


class _Recorder:
    """Stub for store.delete_sources() so the endpoint can be tested without a DB.

    We keep the real store (migrations run against it on startup) and only
    replace its delete_sources method with this recorder.
    """

    def __init__(self, removed: int = 0):
        self._removed = removed
        self.calls: list[list[str]] = []

    async def __call__(self, source_paths):
        self.calls.append(list(source_paths))
        return self._removed


def _app_with(recorder: _Recorder | None):
    app = make_app("hash")
    if recorder is not None:
        app["store"].delete_sources = recorder
    return app


async def _post(payload, *, recorder: _Recorder | None = None):
    async with TestClient(TestServer(_app_with(recorder))) as cli:
        resp = await cli.post("/documents/batch-delete", json=payload)
        ct = resp.headers.get("Content-Type", "")
        body = await resp.json() if "application/json" in ct else await resp.text()
        return resp.status, body


async def _post_raw(data: str, *, recorder: _Recorder | None = None):
    async with TestClient(TestServer(_app_with(recorder))) as cli:
        resp = await cli.post(
            "/documents/batch-delete", data=data,
            headers={"Content-Type": "application/json"},
        )
        return resp.status


def test_batch_delete_removes_listed_sources():
    rec = _Recorder(removed=5)
    status, body = asyncio.run(
        _post({"sources": ["upload://a.md", "upload://b.md"]}, recorder=rec))
    assert status == 200
    assert body == {"sources": ["upload://a.md", "upload://b.md"], "removed": 5}
    assert rec.calls == [["upload://a.md", "upload://b.md"]]


def test_batch_delete_drops_blank_and_non_string_sources():
    rec = _Recorder(removed=1)
    status, body = asyncio.run(
        _post({"sources": ["keep", "  ", "", 42, None]}, recorder=rec))
    assert status == 200
    assert body["sources"] == ["keep"]
    assert rec.calls == [["keep"]]


def test_batch_delete_missing_sources_returns_400():
    rec = _Recorder()
    status, _ = asyncio.run(_post({"wrong_key": ["x"]}, recorder=rec))
    assert status == 400
    assert rec.calls == []


def test_batch_delete_non_list_sources_returns_400():
    rec = _Recorder()
    status, _ = asyncio.run(_post({"sources": "not-a-list"}, recorder=rec))
    assert status == 400
    assert rec.calls == []


def test_batch_delete_empty_list_returns_400():
    rec = _Recorder()
    status, _ = asyncio.run(_post({"sources": []}, recorder=rec))
    assert status == 400
    assert rec.calls == []


def test_batch_delete_all_blank_sources_returns_400():
    rec = _Recorder()
    status, _ = asyncio.run(_post({"sources": ["  ", "", None]}, recorder=rec))
    assert status == 400
    assert rec.calls == []


def test_batch_delete_invalid_json_returns_400():
    rec = _Recorder()
    status = asyncio.run(_post_raw("{not json", recorder=rec))
    assert status == 400
    assert rec.calls == []
