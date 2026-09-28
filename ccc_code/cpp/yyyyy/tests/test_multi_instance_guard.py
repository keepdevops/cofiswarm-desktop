"""Tests for the multi-instance guard introduced in PR #50.

Covers _already_running() (PID-file check) and the stale-port cleanup helpers
in _proc.py. run_launch() itself is covered in test_run_launch.py.

No real processes are launched — all subprocess and os.kill calls are patched.

Patch-target note: patch _proc helpers at their origin module
(orchestration.lifecycle._proc.*).
"""
from __future__ import annotations

import signal
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from orchestration.lifecycle._proc import kill_pids, lsof_pids_on_port, _pid_alive
from orchestration.lifecycle.launch import _already_running


# ---------------------------------------------------------------------------
# _already_running — PID file parsing + liveness checks
# ---------------------------------------------------------------------------

def test_already_running_no_file(tmp_path):
    assert _already_running(tmp_path / "matrix.pids") == []


def test_already_running_empty_file(tmp_path):
    pid_file = tmp_path / "matrix.pids"
    pid_file.write_text("")
    assert _already_running(pid_file) == []


def test_already_running_skips_non_digit_lines(tmp_path):
    pid_file = tmp_path / "matrix.pids"
    pid_file.write_text("# comment\n\nnotanumber\n")
    with patch("os.kill"):  # no digits → os.kill never called
        result = _already_running(pid_file)
    assert result == []


def test_already_running_dead_pid_excluded(tmp_path):
    pid_file = tmp_path / "matrix.pids"
    pid_file.write_text("99999\n")
    with patch("os.kill", side_effect=ProcessLookupError):
        result = _already_running(pid_file)
    assert result == []


def test_already_running_live_pid_included(tmp_path):
    pid_file = tmp_path / "matrix.pids"
    pid_file.write_text("1234\n")
    with patch("os.kill", return_value=None):  # signal 0 succeeds → alive
        result = _already_running(pid_file)
    assert result == [1234]


def test_already_running_permission_error_counts_as_live(tmp_path):
    # PermissionError means the process exists but is owned by another user.
    pid_file = tmp_path / "matrix.pids"
    pid_file.write_text("5678\n")
    with patch("os.kill", side_effect=PermissionError):
        result = _already_running(pid_file)
    assert result == [5678]


def test_already_running_mixed_pids(tmp_path):
    pid_file = tmp_path / "matrix.pids"
    pid_file.write_text("111\n222\n333\n")

    def kill_side_effect(pid, sig):
        if pid == 222:
            raise ProcessLookupError

    with patch("os.kill", side_effect=kill_side_effect):
        result = _already_running(pid_file)
    assert result == [111, 333]


def test_already_running_ignores_whitespace_in_lines(tmp_path):
    pid_file = tmp_path / "matrix.pids"
    pid_file.write_text("  4242  \n")
    with patch("os.kill", return_value=None):
        result = _already_running(pid_file)
    assert result == [4242]


# ---------------------------------------------------------------------------
# _proc helpers
# ---------------------------------------------------------------------------

def test_pid_alive_true_when_signal_succeeds():
    with patch("os.kill", return_value=None):
        assert _pid_alive(1234) is True


def test_pid_alive_false_when_process_lookup_error():
    with patch("os.kill", side_effect=ProcessLookupError):
        assert _pid_alive(1234) is False


def test_pid_alive_true_on_permission_error():
    # PermissionError → process exists but not ours; still counts as alive.
    with patch("os.kill", side_effect=PermissionError):
        assert _pid_alive(1234) is True


def test_kill_pids_empty_list_returns_empty():
    assert kill_pids([]) == []


def test_kill_pids_sigterm_then_sigkill_on_survivor():
    os_kill_calls = []

    def fake_os_kill(pid, sig):
        os_kill_calls.append((pid, sig))

    def fake_alive_pids(pids):
        # Alive until SIGKILL has been issued; dead after.
        sigkill_sent = any(s == signal.SIGKILL for _, s in os_kill_calls)
        return [] if sigkill_sent else list(pids)

    with patch("orchestration.lifecycle._proc.os.kill", side_effect=fake_os_kill), \
         patch("orchestration.lifecycle._proc._alive_pids", side_effect=fake_alive_pids), \
         patch("orchestration.lifecycle._proc.time.sleep", return_value=None):
        survivors = kill_pids([4242], term_wait=0.01)

    sent_sigs = [sig for _, sig in os_kill_calls if _ == 4242]
    assert signal.SIGTERM in sent_sigs
    assert signal.SIGKILL in sent_sigs
    assert survivors == []


def test_kill_pids_no_sigkill_when_term_sufficient():
    os_kill_calls = []

    def fake_os_kill(pid, sig):
        os_kill_calls.append(sig)

    # Process dies immediately after SIGTERM.
    with patch("orchestration.lifecycle._proc.os.kill", side_effect=fake_os_kill), \
         patch("orchestration.lifecycle._proc._alive_pids", return_value=[]), \
         patch("orchestration.lifecycle._proc.time.sleep", return_value=None):
        survivors = kill_pids([9898], term_wait=0.01)

    assert signal.SIGKILL not in os_kill_calls
    assert survivors == []


def test_lsof_pids_on_port_parses_output():
    fake = MagicMock()
    fake.stdout = "1234\n5678\n"
    with patch("subprocess.run", return_value=fake):
        result = lsof_pids_on_port(3002)
    assert result == [1234, 5678]


def test_lsof_pids_on_port_empty_when_nothing_bound():
    fake = MagicMock()
    fake.stdout = ""
    with patch("subprocess.run", return_value=fake):
        result = lsof_pids_on_port(3002)
    assert result == []


def test_lsof_pids_on_port_returns_empty_when_lsof_missing():
    with patch("subprocess.run", side_effect=FileNotFoundError):
        result = lsof_pids_on_port(3002)
    assert result == []
