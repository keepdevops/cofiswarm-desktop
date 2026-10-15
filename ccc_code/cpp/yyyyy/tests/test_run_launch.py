"""run_launch(): double-launch guard, PID-file bookkeeping, stale-port cleanup.

Split out of test_multi_instance_guard.py. No real processes are launched.

The old tests fed _spawn and lsof_pids_on_port fixed-length answer lists, so
every new process launch starts (the files sidecar on :8002, 0205bf7) ran them
dry with StopIteration. Mocks here answer any number of calls — PIDs from a
counter, lsof by port — and tests assert on what matters, not call counts.

Isolation: run_launch copies os.environ, so port overrides from the shell
would move the ports under test. It also calls configure_engines, which POSTs
to the proxy on 127.0.0.1:3002 — a LIVE stack if one is running. Both are
neutralised in _isolated_launch.

Patch-target note: owned_pids_on_port and kill_pids are imported at module
level by launch.py, so they are patched on launch itself; configure_engines is
imported INSIDE run_launch(), so it is patched at its origin module. Ownership
filtering itself is covered by test_port_sweep_ownership.py.
"""
from __future__ import annotations

import itertools
import os
from contextlib import ExitStack, contextmanager
from unittest.mock import patch

from orchestration.lifecycle.launch import run_launch

# Env that would change which processes/ports run_launch touches.
_LAUNCH_ENV = ("MATRIX_PROXY_PORT", "MATRIX_COORDINATOR_PORT",
               "ORCH_SIDECAR_PORT", "FILES_SIDECAR_PORT")


def _fake_repo(tmp_path):
    (tmp_path / "logs").mkdir()
    # Default bin dir is dist/bin — the shipped layout dev follows.
    (tmp_path / "dist" / "bin").mkdir(parents=True)
    proxy = tmp_path / "dist" / "bin" / "proxy"
    proxy.write_text("#!/bin/sh\n")
    proxy.chmod(0o755)
    return tmp_path / "logs" / "matrix.pids"


@contextmanager
def _isolated_launch(tmp_path, *, spawn=None, stale=None, killed=None):
    """Patch run_launch's side effects. `stale` maps port -> our pids on it;
    `killed` collects every pid kill_pids is asked to kill."""
    stale = stale or {}
    killed = [] if killed is None else killed
    pids = itertools.count(2001)

    def fake_kill(pids_, **_kw):
        killed.extend(pids_)
        return []

    env = {k: v for k, v in os.environ.items() if k not in _LAUNCH_ENV}
    with ExitStack() as st:
        st.enter_context(patch.dict(os.environ, env, clear=True))
        st.enter_context(patch("orchestration.lifecycle.launch.REPO", tmp_path))
        st.enter_context(patch("orchestration.lifecycle.launch._source_env_file", return_value={}))
        st.enter_context(patch("orchestration.lifecycle.launch._spawn",
                               side_effect=spawn or (lambda *a, **k: next(pids))))
        st.enter_context(patch("orchestration.lifecycle.launch.owned_pids_on_port",
                               side_effect=lambda port: list(stale.get(port, []))))
        st.enter_context(patch("orchestration.lifecycle.launch.kill_pids", side_effect=fake_kill))
        st.enter_context(patch("orchestration.lifecycle._configure.configure_engines",
                               return_value=True))
        st.enter_context(patch("orchestration.lifecycle.launch.shutil.which",
                               return_value="/usr/bin/npm"))
        st.enter_context(patch("orchestration.lifecycle.launch.time.sleep", return_value=None))
        st.enter_context(patch("os.kill", side_effect=ProcessLookupError))
        yield killed


# ---------------------------------------------------------------------------
# Double-launch guard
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


def test_second_launch_allowed_after_dead_pids(tmp_path):
    """A re-launch is permitted once all previously recorded PIDs are dead."""
    pid_file = _fake_repo(tmp_path)
    pid_file.write_text("8888\n")  # left from a previous run; os.kill → dead

    with _isolated_launch(tmp_path):
        rc = run_launch()

    assert rc == 0


# ---------------------------------------------------------------------------
# PID-file bookkeeping
# ---------------------------------------------------------------------------

def test_run_launch_resets_pid_file_on_clean_start(tmp_path):
    pid_file = _fake_repo(tmp_path)
    pid_file.write_text("0\n")  # stale PID from a previous run → ProcessLookupError

    with _isolated_launch(tmp_path, spawn=lambda *a, **k: 1111):
        run_launch()

    contents = pid_file.read_text().splitlines()
    assert "0" not in contents   # old stale entry wiped
    assert "1111" in contents    # fresh pid written


def test_run_launch_writes_every_spawned_pid(tmp_path):
    # Every process run_launch starts — proxy, orchestrate sidecar, files
    # sidecar, UI — must land in the
    # PID file, or `brewctl down` cannot find it. Count-agnostic on purpose.
    pid_file = _fake_repo(tmp_path)
    spawned = []

    def spawn(*_a, **_k):
        spawned.append(2001 + len(spawned))
        return spawned[-1]

    with _isolated_launch(tmp_path, spawn=spawn):
        run_launch()

    assert len(spawned) >= 4, spawned  # proxy + orchestrate + files + UI
    assert set(pid_file.read_text().split()) == {str(p) for p in spawned}


# ---------------------------------------------------------------------------
# Stale-port cleanup via owned_pids_on_port + kill_pids
# ---------------------------------------------------------------------------

def test_run_launch_kills_stale_proxy_before_starting(tmp_path):
    _fake_repo(tmp_path)
    with _isolated_launch(tmp_path, stale={3002: [5555]}) as killed:
        run_launch()
    assert 5555 in killed


def test_run_launch_kills_stale_orchestrate_sidecar_before_starting(tmp_path):
    _fake_repo(tmp_path)
    with _isolated_launch(tmp_path, stale={3003: [6666]}) as killed:
        run_launch()
    assert 6666 in killed


def test_run_launch_kills_stale_files_sidecar_before_starting(tmp_path):
    _fake_repo(tmp_path)
    with _isolated_launch(tmp_path, stale={8002: [7777]}) as killed:
        run_launch()
    assert 7777 in killed


def test_run_launch_never_configures_a_live_stack(tmp_path):
    # configure_engines POSTs to 127.0.0.1:3002; the isolation must stub it so
    # a test run can never reconfigure a real running swarm.
    _fake_repo(tmp_path)
    with _isolated_launch(tmp_path), \
         patch("orchestration.lifecycle._configure.configure_engines") as cfg:
        run_launch()
    cfg.assert_called_once()
