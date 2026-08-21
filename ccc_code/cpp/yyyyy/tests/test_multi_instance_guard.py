"""Tests for the multi-instance guard introduced in PR #50.

Covers _already_running() (PID-file check), run_launch() early-exit on a
live instance, PID-file reset on a clean launch, and the stale-port cleanup
helpers in _proc.py.

No real processes are launched — all subprocess and os.kill calls are patched.

Patch-target note: lsof_pids_on_port and kill_pids are imported INSIDE
run_launch() via `from ._proc import …`, so they must be patched at their
origin module (orchestration.lifecycle._proc.*), not on the launch module.
"""
from __future__ import annotations

import contextlib
import signal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from orchestration.lifecycle._proc import kill_pids, lsof_pids_on_port, _pid_alive
from orchestration.lifecycle.launch import _already_running, run_launch
from orchestration.lifecycle.shutdown import run_shutdown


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
# run_launch — early-exit when an instance is already running
# ---------------------------------------------------------------------------

def test_run_launch_aborts_when_instance_already_running(tmp_path):
    pid_file = tmp_path / "logs" / "matrix.pids"
    pid_file.parent.mkdir(parents=True)
    pid_file.write_text("1234\n")

    with patch("orchestration.lifecycle.launch.REPO", tmp_path), \
         patch("orchestration.lifecycle.launch._source_env_file", return_value={}), \
         patch("os.kill", return_value=None):  # pid 1234 is alive
        rc = run_launch()

    assert rc == 1


def test_run_launch_prints_fatal_message_on_double_launch(tmp_path, capsys):
    pid_file = tmp_path / "logs" / "matrix.pids"
    pid_file.parent.mkdir(parents=True)
    pid_file.write_text("7777\n")

    with patch("orchestration.lifecycle.launch.REPO", tmp_path), \
         patch("orchestration.lifecycle.launch._source_env_file", return_value={}), \
         patch("os.kill", return_value=None):
        run_launch()

    out = capsys.readouterr().out
    assert "FATAL" in out
    assert "7777" in out
    assert "shutdown" in out.lower()


def test_run_launch_resets_pid_file_on_clean_start(tmp_path):
    # Simulate stale (dead) PIDs left from a previous run.
    logs = tmp_path / "logs"
    logs.mkdir()
    pid_file = logs / "matrix.pids"
    pid_file.write_text("0\n")  # stale PID → ProcessLookupError

    proxy = tmp_path / "proxy"
    proxy.write_text("#!/bin/sh\n")
    proxy.chmod(0o755)

    with patch("orchestration.lifecycle.launch.REPO", tmp_path), \
         patch("orchestration.lifecycle.launch._source_env_file", return_value={}), \
         patch("orchestration.lifecycle.launch._spawn", return_value=1111), \
         patch("orchestration.lifecycle._proc.lsof_pids_on_port", return_value=[]), \
         patch("orchestration.lifecycle._proc.kill_pids", return_value=[]), \
         patch("orchestration.lifecycle.launch.shutil.which", return_value="/usr/bin/npm"), \
         patch("os.kill", side_effect=ProcessLookupError):
        run_launch()

    contents = pid_file.read_text()
    assert "0" not in contents   # old stale entry wiped
    assert "1111" in contents    # fresh pid written


# ---------------------------------------------------------------------------
# run_launch — process set and stale-port cleanup
# ---------------------------------------------------------------------------
# These used to hardcode the launch shape: three spawn results in a fixed-length
# iter, and two lsof results consumed POSITIONALLY. run_launch has since grown
# the zmq_broker and the files sidecar, so both iterators ran dry and all three
# tests died with StopIteration inside the patch — an error that names nothing
# about what actually changed.
#
# Neither iterator is replaced with a bigger one, because that just moves the
# expiry date. The spawn mock counts instead of enumerating, and lsof is keyed
# BY PORT instead of by call order, so adding another service to run_launch
# cannot break these again. What is asserted is the invariant the tests are
# named for — every spawned pid is recorded, and a stale holder of a port the
# launcher claims gets killed first — not the current inventory of services.
#
# The bus is also pinned per-run. _bus_enabled reads MATRIX_ZMQ_BUS out of the
# environment, and the env overlay is patched to {}, so the broker branch was
# silently decided by whether the developer's shell had matrix-env.sh sourced:
# the same test exercised a different code path for different people. Both
# states are now run explicitly.


@contextlib.contextmanager
def _launched(tmp_path, *, bus, stale=None):
    """Run run_launch() against a fake tree with every external effect patched.

    Yields a record of what the launcher did: `spawns` (pids handed out, in
    order), `killed` (pids it asked to die) and `probed` (ports it checked).

    rebuild_if_stale and configure_engines are patched out deliberately. Both
    reach outside the fake tree — configure_engines POSTs to the proxy port,
    which on a developer box with the stack up is a LIVE proxy, so an unpatched
    run would reconfigure the running swarm as a side effect of a unit test.
    """
    stale = stale or {}
    spawns, killed, probed = [], [], []

    def fake_spawn(cmd, log_path, env):
        spawns.append(2000 + len(spawns))
        return spawns[-1]

    def fake_lsof(port):
        probed.append(port)
        return list(stale.get(port, []))

    def fake_kill(pids, **kw):
        killed.extend(pids)
        return []

    logs = tmp_path / "logs"
    logs.mkdir(exist_ok=True)
    proxy = tmp_path / "proxy"
    proxy.write_text("#!/bin/sh\n")
    proxy.chmod(0o755)

    broker = tmp_path / "zmq_broker"
    broker.write_text("#!/bin/sh\n")
    broker.chmod(0o755)

    with contextlib.ExitStack() as stack:
        p = stack.enter_context
        p(patch("orchestration.lifecycle.launch.REPO", tmp_path))
        p(patch("orchestration.lifecycle.launch._source_env_file", return_value={}))
        p(patch("orchestration.lifecycle.launch._spawn", side_effect=fake_spawn))
        p(patch("orchestration.lifecycle.launch._bus_enabled", return_value=bus))
        p(patch("orchestration.lifecycle.launch._find_or_build_broker",
                return_value=broker if bus else None))
        p(patch("orchestration.lifecycle._proc.lsof_pids_on_port", side_effect=fake_lsof))
        p(patch("orchestration.lifecycle._proc.kill_pids", side_effect=fake_kill))
        p(patch("orchestration.lifecycle._build.rebuild_if_stale", return_value=0))
        p(patch("orchestration.lifecycle._configure.configure_engines", return_value=True))
        p(patch("orchestration.lifecycle.launch.shutil.which", return_value="/usr/bin/npm"))
        p(patch("orchestration.lifecycle.launch.time.sleep", return_value=None))
        p(patch("os.kill", side_effect=ProcessLookupError))
        run_launch()

    yield SimpleNamespace(spawns=spawns, killed=killed, probed=probed,
                          pid_file=logs / "matrix.pids")


@pytest.mark.parametrize("bus", [False, True], ids=["bus-off", "bus-on"])
def test_run_launch_writes_all_pids(tmp_path, bus):
    """Every process run_launch spawns is recorded in matrix.pids.

    Count-agnostic on purpose: brewctl shutdown kills what this file lists, so
    a spawn missing from it is an orphan holding a port (and, for a model
    server, multi-GB of weights). That is the property worth pinning — not how
    many services the launcher happens to start this month.
    """
    with _launched(tmp_path, bus=bus) as run:
        pass

    recorded = run.pid_file.read_text().splitlines()
    assert run.spawns, "run_launch spawned nothing — the launch path is broken"
    assert [str(p) for p in run.spawns] == recorded, (
        f"pid file does not match what was spawned: "
        f"spawned={run.spawns} recorded={recorded}")


def test_run_launch_starts_broker_only_when_bus_enabled(tmp_path):
    """The bus is opt-in: MATRIX_ZMQ_BUS decides, and it costs exactly one process."""
    with _launched(tmp_path, bus=False) as off:
        pass
    with _launched(tmp_path, bus=True) as on:
        pass

    assert len(on.spawns) == len(off.spawns) + 1, (
        f"bus-on should add exactly the broker: off={len(off.spawns)} "
        f"on={len(on.spawns)}")
    # The broker owns 5560/5561 and must clear stale holders; with the bus off
    # nothing should be touching those ports at all.
    assert {5560, 5561} <= set(on.probed)
    assert not ({5560, 5561} & set(off.probed))


@pytest.mark.parametrize("port,pid", [
    (3002, 5555),   # proxy
    (3003, 6666),   # orchestrate sidecar (ORCH_SIDECAR_PORT)
    (8002, 7777),   # files sidecar (FILES_SIDECAR_PORT)
], ids=["proxy", "orchestrate", "files"])
def test_run_launch_kills_stale_holder_of_each_port(tmp_path, port, pid):
    """A stale process on a port the launcher claims is killed before the spawn.

    Keyed by port rather than by call order, so this keeps testing the right
    service no matter what order run_launch probes them in.
    """
    with _launched(tmp_path, bus=False, stale={port: [pid]}) as run:
        pass

    assert port in run.probed, (
        f"run_launch never probed :{port} — it can no longer detect a stale "
        f"holder of that port")
    assert pid in run.killed, f"stale pid {pid} on :{port} was left running"


def test_run_launch_kills_stale_zmq_broker_when_bus_enabled(tmp_path):
    """Same guarantee for the broker ports, which only exist with the bus on."""
    with _launched(tmp_path, bus=True, stale={5560: [8888]}) as run:
        pass

    assert 8888 in run.killed, "stale zmq_broker on :5560 was left running"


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


def test_lsof_pids_on_port_filters_listen_only():
    """Clients on the port must not be killed — that froze the caller's terminal."""
    fake = MagicMock()
    fake.stdout = "1234\n"
    with patch("subprocess.run", return_value=fake) as run:
        lsof_pids_on_port(3002)
    argv = run.call_args[0][0]
    assert "-sTCP:LISTEN" in argv
    assert "-t" in argv
    assert any(a.startswith("-iTCP:") for a in argv)


def test_ss_fallback_is_listen_only():
    def fake_run(argv, **_kwargs):
        if argv[0] == "lsof":
            raise FileNotFoundError
        m = MagicMock()
        m.stdout = 'LISTEN 0 128 127.0.0.1:3002 users:(("proxy",pid=99,fd=7))\n'
        return m

    with patch("subprocess.run", side_effect=fake_run) as run:
        result = lsof_pids_on_port(3002)
    assert result == [99]
    ss_argv = next(c[0][0] for c in run.call_args_list if c[0][0][0] == "ss")
    assert "-tlnp" in ss_argv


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


def test_kill_pids_does_not_killpg_by_default():
    with patch("orchestration.lifecycle._proc.os.kill"), \
         patch("orchestration.lifecycle._proc.os.killpg") as killpg, \
         patch("orchestration.lifecycle._proc.os.getpgid", return_value=4242), \
         patch("orchestration.lifecycle._proc._alive_pids", return_value=[]), \
         patch("orchestration.lifecycle._proc.time.sleep", return_value=None):
        kill_pids([4242], term_wait=0.01)
    killpg.assert_not_called()


def test_kill_pids_killpg_only_when_requested_session_leader():
    with patch("orchestration.lifecycle._proc.os.kill"), \
         patch("orchestration.lifecycle._proc.os.killpg") as killpg, \
         patch("orchestration.lifecycle._proc.os.getpgid", return_value=5001), \
         patch("orchestration.lifecycle._proc._alive_pids", return_value=[]), \
         patch("orchestration.lifecycle._proc.time.sleep", return_value=None):
        kill_pids([5001], term_wait=0.01, process_group=True)
    assert killpg.called
    assert killpg.call_args[0][0] == 5001


def test_kill_pids_refuses_self_parent_and_pgrp():
    self_pid = __import__("os").getpid()
    with patch("orchestration.lifecycle._proc.os.kill") as killed, \
         patch("orchestration.lifecycle._proc.os.killpg") as killpg, \
         patch("orchestration.lifecycle._proc._alive_pids", return_value=[]), \
         patch("orchestration.lifecycle._proc.time.sleep", return_value=None):
        kill_pids([self_pid], term_wait=0.01, process_group=True)
    killed.assert_not_called()
    killpg.assert_not_called()


# ---------------------------------------------------------------------------
# Idempotency — second launch after clean shutdown is allowed
# ---------------------------------------------------------------------------

def test_second_launch_allowed_after_dead_pids(tmp_path):
    """A re-launch is permitted once all previously recorded PIDs are dead."""
    logs = tmp_path / "logs"
    logs.mkdir()
    pid_file = logs / "matrix.pids"
    pid_file.write_text("8888\n")  # left from a previous run

    proxy = tmp_path / "proxy"
    proxy.write_text("#!/bin/sh\n")
    proxy.chmod(0o755)

    with patch("orchestration.lifecycle.launch.REPO", tmp_path), \
         patch("orchestration.lifecycle.launch._source_env_file", return_value={}), \
         patch("orchestration.lifecycle.launch._spawn", return_value=9001), \
         patch("orchestration.lifecycle._proc.lsof_pids_on_port", return_value=[]), \
         patch("orchestration.lifecycle._proc.kill_pids", return_value=[]), \
         patch("orchestration.lifecycle.launch.shutil.which", return_value="/usr/bin/npm"), \
         patch("os.kill", side_effect=ProcessLookupError):  # 8888 is dead
        rc = run_launch()

    assert rc == 0


# ---------------------------------------------------------------------------
# run_shutdown — recorded pids + pid-file cleanup
# ---------------------------------------------------------------------------

def test_shutdown_kills_recorded_pids_and_clears_file(tmp_path):
    """launch.py's pid file is the roster shutdown must actually tear down.

    Pattern/port sweeps miss npm's node child (session leader only) and leave
    the file in place, so the next brewctl launch aborts as 'already running'.
    """
    logs = tmp_path / "logs"
    logs.mkdir()
    pid_file = logs / "matrix.pids"
    pid_file.write_text("4242\n")
    killed = []
    gone = set()

    def fake_kill(pids, **kwargs):
        assert kwargs.get("process_group") is True
        gone.update(pids)
        killed.extend(pids)
        return []

    def fake_os_kill(pid, _sig):
        if pid in gone:
            raise ProcessLookupError
        return None

    with patch("orchestration.lifecycle.shutdown.REPO", tmp_path), \
         patch("orchestration.lifecycle.shutdown.PID_FILE", pid_file), \
         patch("orchestration.lifecycle.shutdown.pgrep_pids", return_value=[]), \
         patch("orchestration.lifecycle.shutdown.lsof_pids_on_port", return_value=[]), \
         patch("orchestration.lifecycle.shutdown.kill_pids", side_effect=fake_kill), \
         patch("orchestration.lifecycle.shutdown.run_reap", return_value=0), \
         patch("orchestration.lifecycle.shutdown._disable_launchd"), \
         patch("orchestration.lifecycle.shutdown._warn_pgvector"), \
         patch("orchestration.lifecycle.shutdown.os.kill", side_effect=fake_os_kill):
        rc = run_shutdown()

    assert rc == 0
    assert 4242 in killed
    assert pid_file.read_text() == ""


def test_shutdown_clears_stale_dead_pid_file(tmp_path):
    """Dead entries must not linger — launch treats a live-looking file as a stack."""
    logs = tmp_path / "logs"
    logs.mkdir()
    pid_file = logs / "matrix.pids"
    pid_file.write_text("1926749\n1926753\n")

    with patch("orchestration.lifecycle.shutdown.REPO", tmp_path), \
         patch("orchestration.lifecycle.shutdown.PID_FILE", pid_file), \
         patch("orchestration.lifecycle.shutdown.pgrep_pids", return_value=[]), \
         patch("orchestration.lifecycle.shutdown.lsof_pids_on_port", return_value=[]), \
         patch("orchestration.lifecycle.shutdown.kill_pids", return_value=[]), \
         patch("orchestration.lifecycle.shutdown.run_reap", return_value=0), \
         patch("orchestration.lifecycle.shutdown._disable_launchd"), \
         patch("orchestration.lifecycle.shutdown._warn_pgvector"), \
         patch("orchestration.lifecycle.shutdown.os.kill",
               side_effect=ProcessLookupError):
        rc = run_shutdown()

    assert rc == 0
    assert pid_file.read_text() == ""
