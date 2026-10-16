"""run_export: the `brewctl rag export` command, driven with a fake reader."""
from __future__ import annotations

import _paths  # noqa: E402  (ccc_test/python/_paths.py)
import os
from datetime import datetime, timedelta, timezone

import pytest

from orchestration.rag.session_export_cli import ExportRequest, run_export
from orchestration.rag.session_reader import ChunkRow, SourceRow

T0 = datetime(2026, 9, 28, 12, 0, tzinfo=timezone.utc)


class FakeReader:
    def __init__(self, chunks=(), fail=None):
        self.chunks, self.fail = list(chunks), fail
        self.queried, self.closed = [], False

    async def list_sources(self, prefix):
        self.queried.append(prefix)
        if self.fail:
            raise self.fail
        latest = {}
        for c in self.chunks:
            latest[c.source_path] = max(latest.get(c.source_path, c.created_at), c.created_at)
        rows = [SourceRow(s, t) for s, t in latest.items()
                if s[len("agent://"):].startswith(prefix)]
        return sorted(rows, key=lambda r: r.latest, reverse=True)

    async def fetch_chunks(self, session_id):
        return [c for c in self.chunks if c.source_path.startswith(f"agent://{session_id}/")]

    async def close(self):
        self.closed = True


def _chunk(session, agent, text, minutes=0):
    return ChunkRow(f"agent://{session}/{agent}", 0, text, 1, text.count("\n") + 1,
                    T0 + timedelta(minutes=minutes))


SESSION = [_chunk("3f9a12bc", "architect", "design notes"),
           _chunk("3f9a12bc", "security", "threat notes", 5)]


def _run(reader, session="3f9a", agents=None, output=None, force=False):
    return run_export(session, agents, output, force, reader_factory=lambda: reader)


def test_prints_markdown_to_stdout_by_default(capsys):
    reader = FakeReader(SESSION)
    assert _run(reader) == 0
    out = capsys.readouterr().out
    assert out.startswith("# Swarm session 3f9a12bc\n")
    assert "design notes" in out and "threat notes" in out
    assert reader.closed


def test_writes_file_and_creates_parent_dirs(tmp_path, capsys):
    target = tmp_path / "docs" / "swarm" / "plan.md"
    assert _run(FakeReader(SESSION), output=target) == 0
    assert target.read_text().startswith("# Swarm session 3f9a12bc\n")
    assert capsys.readouterr().out == ""


def test_refuses_to_overwrite_without_force_and_never_queries(tmp_path, capsys):
    target = tmp_path / "plan.md"
    target.write_text("my edited notes")
    reader = FakeReader(SESSION)
    assert _run(reader, output=target) == 1
    assert target.read_text() == "my edited notes"
    assert reader.queried == []  # fails fast, before touching the database
    assert "--force" in capsys.readouterr().err


def test_force_replaces_existing_file(tmp_path):
    target = tmp_path / "plan.md"
    target.write_text("old")
    assert _run(FakeReader(SESSION), output=target, force=True) == 0
    assert target.read_text().startswith("# Swarm session")


def test_force_write_is_atomic_and_leaves_no_temp_files(tmp_path):
    target = tmp_path / "plan.md"
    target.write_text("old")
    assert _run(FakeReader(SESSION), output=target, force=True) == 0
    assert target.read_text().startswith("# Swarm session 3f9a12bc\n")
    assert sorted(p.name for p in tmp_path.iterdir()) == ["plan.md"]


def test_atomic_write_keeps_normal_file_permissions(tmp_path):
    umask = os.umask(0o022)
    try:
        fresh, kept = tmp_path / "new.md", tmp_path / "kept.md"
        kept.write_text("old")
        kept.chmod(0o640)
        assert _run(FakeReader(SESSION), output=fresh) == 0
        assert _run(FakeReader(SESSION), output=kept, force=True) == 0
    finally:
        os.umask(umask)
    assert fresh.stat().st_mode & 0o777 == 0o644  # not the 0600 of a temp file
    assert kept.stat().st_mode & 0o777 == 0o640   # --force keeps the file's mode


def test_failed_force_write_keeps_the_existing_file(tmp_path, monkeypatch, capsys, caplog):
    target = tmp_path / "plan.md"
    target.write_text("my edited notes")

    def disk_full(fd):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(os, "fsync", disk_full)  # fails after the bytes are written
    assert _run(FakeReader(SESSION), output=target, force=True) == 1
    assert target.read_text() == "my edited notes"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["plan.md"]
    assert "cannot write" in capsys.readouterr().err
    assert "No space left on device" in caplog.text


def test_agents_filter_and_order(capsys):
    assert _run(FakeReader(SESSION), agents="security, architect") == 0
    out = capsys.readouterr().out
    assert out.index("## security") < out.index("## architect")


def test_duplicate_agents_render_once_in_first_order(capsys):
    assert _run(FakeReader(SESSION), agents="security,architect,security") == 0
    out = capsys.readouterr().out
    assert out.count("## security") == 1 and out.count("## architect") == 1
    assert out.index("## security") < out.index("## architect")
    assert ExportRequest(session="3f9a", agents=["b", "a", "b", "a"]).agents == ["b", "a"]


def test_invalid_inputs_exit_2(capsys):
    reader = FakeReader(SESSION)
    assert _run(reader, session="3f9") == 2        # too short
    assert _run(reader, session="3f9a/../") == 2   # outside the stored charset
    assert _run(reader, agents="arch/itect") == 2
    assert _run(reader, agents=" , ") == 2         # empty list
    assert reader.queried == []
    assert "invalid input" in capsys.readouterr().err


def test_no_match_lists_recent_sessions(capsys):
    reader = FakeReader(SESSION + [_chunk("77aa00ff", "architect", "x", 9)])
    assert _run(reader, session="zzzz") == 1
    err = capsys.readouterr().err
    assert "no swarm session matches 'zzzz'" in err
    assert err.index("77aa00ff") < err.index("3f9a12bc")  # newest first


def test_no_match_listing_has_seconds_agents_and_cap(capsys):
    many = [_chunk(f"77aa{i:04d}", "architect", "x", 10 + i) for i in range(12)]
    assert _run(FakeReader(SESSION + many), session="zzzz") == 1
    err = capsys.readouterr().err
    stamp = (T0 + timedelta(minutes=21)).astimezone().strftime("%Y-%m-%d %H:%M:%S")
    assert f"77aa0011  (updated {stamp}; agents: architect)" in err
    assert "3f9a12bc" not in err  # oldest of 13 sessions, past the cap of 10
    assert "… and 3 more" in err


def test_ambiguous_prefix_exits_1(capsys):
    reader = FakeReader(SESSION + [_chunk("3f9a99ff", "architect", "x")])
    assert _run(reader, session="3f9a") == 1
    assert "matches 2 sessions" in capsys.readouterr().err


def test_unreachable_database_points_at_health_check(capsys, caplog):
    reader = FakeReader(fail=ConnectionRefusedError("refused"))
    assert _run(reader) == 1
    assert "brewctl rag health" in capsys.readouterr().err
    assert "cannot read pgvector" in caplog.text
    assert reader.closed


def test_write_failure_is_not_reported_as_database_error(tmp_path, capsys, caplog):
    blocker = tmp_path / "afile"
    blocker.write_text("x")
    target = blocker / "plan.md"
    assert _run(FakeReader(SESSION), output=target) == 1
    err = capsys.readouterr().err
    assert "cannot write" in err
    assert str(target) in err
    assert "pgvector" not in err
    assert "rag health" not in err
    assert "cannot write" in caplog.text


@pytest.mark.skipif(os.geteuid() == 0, reason="root ignores directory permissions")
def test_unreadable_output_dir_is_not_reported_as_database_error(tmp_path, capsys, caplog):
    locked = tmp_path / "locked"
    locked.mkdir()
    locked.chmod(0)
    target = locked / "plan.md"
    reader = FakeReader(SESSION)
    try:
        assert _run(reader, output=target) == 1
    finally:
        locked.chmod(0o700)
    err = capsys.readouterr().err
    assert f"rag export: cannot check {target}:" in err
    assert "pgvector" not in err and "rag health" not in err
    assert "cannot check" in caplog.text
    assert reader.queried == []


def test_directory_as_output_is_refused(tmp_path, capsys):
    reader = FakeReader(SESSION)
    for force in (False, True):
        assert _run(reader, output=tmp_path, force=force) == 1
        err = capsys.readouterr().err
        assert f"{tmp_path} is a directory; give a file path" in err
        assert "may hold your edits" not in err
    assert reader.queried == []


def test_malformed_source_row_exits_1_with_readable_message(capsys, caplog):
    reader = FakeReader(SESSION + [ChunkRow("agent://3f9a-broken", 0, "x", 1, 1, T0)])
    assert _run(reader, session="3f9a") == 1
    err = capsys.readouterr().err
    assert "malformed agent:// source: 'agent://3f9a-broken'" in err
    assert "Traceback" not in err
    assert "malformed" in caplog.text


# --- brewctl wiring ---------------------------------------------------------
import importlib.machinery
import importlib.util
import sys
from pathlib import Path
from unittest.mock import patch

SCRIPTS = _paths.REPO / "ccc_scripts"


def _load_brewctl():
    # Load the implementation by path, unstubbed.
    loader = importlib.machinery.SourceFileLoader("brewctl_export_test", str(SCRIPTS / "brewctl.py"))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


def test_brewctl_rag_export_calls_run_export(tmp_path):
    brewctl = _load_brewctl()
    argv = ["brewctl", "rag", "export", "3f9a12bc", "-o", str(tmp_path / "p.md"),
            "--agents", "architect,security", "--force"]
    with patch.object(sys, "argv", argv), \
         patch("orchestration.rag.session_export_cli.run_export", return_value=0) as run:
        assert brewctl.main() == 0
    run.assert_called_once_with("3f9a12bc", "architect,security", tmp_path / "p.md", True)


def test_brewctl_has_one_implementation():
    # ccc_scripts/brewctl is the implementation and brewctl.py a symlink to it.
    # They were once two tracked copies that drifted (the .py lost `reap`), so
    # there must never be a second file again — and both names must work.
    import subprocess
    assert (SCRIPTS / "brewctl.py").is_symlink()
    assert (SCRIPTS / "brewctl.py").resolve() == (SCRIPTS / "brewctl").resolve()
    out = subprocess.run([sys.executable, str(SCRIPTS / "brewctl"), "rag", "--help"],
                         capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    assert "export" in out.stdout
