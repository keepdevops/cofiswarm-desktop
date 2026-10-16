"""Integration tests for POST /api/history/entry (C++ coordinator route)."""


def test_history_entry_persists_orchestrate_run(matrix):
    status, body = matrix.post("/api/history/entry", {
        "prompt": "design a queue",
        "result": "use a ring buffer",
        "mode": "map_reduce",
        "session_id": "sess-orch-1",
        "temperature": 0.3,
    })
    assert status == 200
    assert body.get("ok") is True

    # The stored entry: same shape streaming/dispatch runs produce
    # (coordinator_run_record.h), with no agent outputs and the orchestrate marker.
    status, history = matrix.get("/api/history")
    assert status == 200
    entries = history if isinstance(history, list) else history.get("history", [])
    entry = next(e for e in entries if e.get("_run_id") == body["run_id"])
    assert entry["prompt"] == "design a queue"
    assert entry["_final"] == "use a ring buffer"
    assert entry["_mode"] == "map_reduce"
    assert entry["_session_id"] == "sess-orch-1"
    assert entry["temperature"] == 0.3
    assert entry["_orchestrate"] is True
    assert isinstance(entry["timestamp"], int)
    bookkeeping = {"prompt", "temperature", "timestamp"}
    assert all(k.startswith("_") or k in bookkeeping for k in entry), entry


def test_history_entry_requires_prompt(matrix):
    status, _ = matrix.post("/api/history/entry", {
        "result": "orphan result",
        "mode": "flat",
    })
    assert status == 400
