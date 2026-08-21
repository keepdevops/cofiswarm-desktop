"""Process helpers — thin wrappers around lsof/pgrep/kill for the lifecycle CLI."""
from __future__ import annotations

import logging
import os
import re
import signal
import subprocess
import time

logger = logging.getLogger(__name__)


_PORT_PROBE_TIMEOUT_S = 5


def lsof_pids_on_port(port: int) -> list[int]:
    """PIDs *listening* on a TCP port — never connected clients.

    A bare `lsof -ti :PORT` also returns clients (the shell that curled the
    UI, a browser helper, the Cursor terminal). Signalling those — especially
    with killpg when the pid is a session leader — takes down the process
    group that issued `brewctl shutdown`. The C++ proxy already documents this
    (proxy_shutdown_swarm.cpp): filter with `-sTCP:LISTEN`.

    lsof ships with macOS but is not guaranteed on a minimal Linux install, so
    fall back to ss (listen-only) then fuser."""
    try:
        out = subprocess.run(
            ["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"],
            capture_output=True, text=True, check=False,
            timeout=_PORT_PROBE_TIMEOUT_S,
        )
    except FileNotFoundError:
        return _ss_pids_on_port(port)
    except subprocess.TimeoutExpired as exc:
        logger.error("lsof timed out inspecting port %d: %s", port, exc)
        return []
    return [int(p) for p in out.stdout.split() if p.strip().isdigit()]


def _ss_pids_on_port(port: int) -> list[int]:
    try:
        # -l: listening sockets only. -tanp also lists ESTAB clients.
        out = subprocess.run(
            ["ss", "-tlnp", f"sport = :{port}"],
            capture_output=True, text=True, check=False,
            timeout=_PORT_PROBE_TIMEOUT_S,
        )
    except FileNotFoundError:
        return _fuser_pids_on_port(port)
    except subprocess.TimeoutExpired as exc:
        logger.error("ss timed out inspecting port %d: %s", port, exc)
        return []
    # ss prints users:(("proxy",pid=1234,fd=7)) — one entry per socket.
    return sorted({int(p) for p in re.findall(r"pid=(\d+)", out.stdout)})


def _fuser_pids_on_port(port: int) -> list[int]:
    try:
        out = subprocess.run(
            ["fuser", "-n", "tcp", str(port)],
            capture_output=True, text=True, check=False,
            timeout=_PORT_PROBE_TIMEOUT_S,
        )
    except FileNotFoundError as exc:
        logger.error("no lsof, ss or fuser to inspect port %d: %s", port, exc)
        return []
    except subprocess.TimeoutExpired as exc:
        logger.error("fuser timed out inspecting port %d: %s", port, exc)
        return []
    return [int(p) for p in out.stdout.split() if p.strip().isdigit()]


def ps_command(pid: int) -> str:
    """Full command line of a pid; empty when it has already exited."""
    try:
        out = subprocess.run(
            ["ps", "-p", str(pid), "-o", "command="],
            capture_output=True, text=True, check=False,
        )
    except FileNotFoundError as exc:
        logger.error("ps not available, cannot read command for %d: %s", pid, exc)
        return ""
    return out.stdout.strip()


def ps_rss_mb(pid: int) -> int:
    """Resident set size in MB; 0 when the pid is gone or ps is unavailable."""
    try:
        out = subprocess.run(
            ["ps", "-p", str(pid), "-o", "rss="],
            capture_output=True, text=True, check=False,
        )
        return int(out.stdout.strip() or "0") // 1024
    except FileNotFoundError as exc:
        logger.error("ps not available, cannot read RSS for %d: %s", pid, exc)
        return 0
    except ValueError as exc:
        logger.error("unparseable ps RSS for %d: %s", pid, exc)
        return 0


def pgrep_pids(pattern: str) -> list[int]:
    try:
        out = subprocess.run(
            ["pgrep", "-f", pattern],
            capture_output=True, text=True, check=False,
            timeout=_PORT_PROBE_TIMEOUT_S,
        )
    except FileNotFoundError as exc:
        logger.error("pgrep not available: %s", exc)
        return []
    except subprocess.TimeoutExpired as exc:
        logger.error("pgrep timed out matching %r: %s", pattern, exc)
        return []
    return [int(p) for p in out.stdout.split() if p.strip().isdigit()]


def _caller_guard() -> set[int]:
    """PIDs we must never signal: this process, its parent, its group leader."""
    return {os.getpid(), os.getppid(), os.getpgrp()}


def _in_caller_group(pid: int) -> bool:
    try:
        return os.getpgid(pid) == os.getpgrp()
    except (ProcessLookupError, PermissionError, OSError):
        return False


def _send(pids: list[int], sig: int, *, process_group: bool = False) -> None:
    guard = _caller_guard()
    for pid in pids:
        if pid <= 1 or pid in guard or _in_caller_group(pid):
            logger.error("refusing to signal pid %d (self/parent/caller group)", pid)
            continue
        try:
            os.kill(pid, sig)
        except ProcessLookupError:
            pass
        except PermissionError as exc:
            logger.error("kill %d (%s): %s", pid, sig, exc)
        # killpg is ONLY for known session-leader spawns (matrix.pids / launch
        # children with start_new_session=True). Applying it to lsof/pgrep hits
        # would take down a user's terminal if that pid leads the foreground
        # session.
        if not process_group:
            continue
        try:
            if os.getpgid(pid) == pid:
                os.killpg(pid, sig)
        except (ProcessLookupError, PermissionError, OSError):
            pass


def kill_pids(
    pids: list[int], *, term_wait: float = 3.0, kill_wait: float = 5.0,
    process_group: bool = False,
) -> list[int]:
    """SIGTERM, wait up to term_wait seconds, then SIGKILL any survivors and
    poll up to kill_wait seconds for them to exit. GPU-backed workers
    (llama-server/Metal, mlx_lm) can take several seconds to tear down after
    SIGKILL, so a fixed short sleep produced false "still alive" reports.
    Returns the list of PIDs genuinely still alive after both signals.

    process_group=True also signals the pid's session when it is the leader —
    use that only for recorded launch pids, never for lsof/pgrep hits."""
    if not pids:
        return []
    _send(pids, signal.SIGTERM, process_group=process_group)
    survivors = _poll_until_gone(pids, term_wait)
    if not survivors:
        return []
    _send(survivors, signal.SIGKILL, process_group=process_group)
    return _poll_until_gone(survivors, kill_wait)


def _poll_until_gone(pids: list[int], timeout: float) -> list[int]:
    """Poll until every pid is gone or timeout elapses; return the stragglers."""
    deadline = time.time() + timeout
    while True:
        alive = _alive_pids(pids)
        if not alive or time.time() >= deadline:
            return alive
        time.sleep(0.1)


def _alive_pids(pids: list[int]) -> list[int]:
    """Return the subset of pids that are genuinely alive (running, not zombie).

    Uses a single `ps` invocation for the whole batch instead of one per pid,
    so polling a stuck shutdown doesn't spawn a subprocess per pid per tick.
    A pid absent from the ps output has exited; one whose STAT starts with 'Z'
    is a zombie pending reap and is treated as gone."""
    if not pids:
        return []
    try:
        out = subprocess.run(
            ["ps", "-o", "pid=,stat=", "-p", ",".join(str(p) for p in pids)],
            capture_output=True, text=True, check=False,
        )
    except FileNotFoundError as exc:
        logger.error("ps not available, falling back to per-pid liveness: %s", exc)
        return [p for p in pids if _pid_alive(p)]
    wanted = set(pids)
    alive = []
    for line in out.stdout.splitlines():
        parts = line.split()
        if len(parts) < 2:
            continue
        try:
            pid = int(parts[0])
        except ValueError:
            continue
        if pid in wanted and not parts[1].startswith("Z"):
            alive.append(pid)
    return alive


def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    # A zombie still answers signal 0 but is effectively dead — pending reap
    # by its parent. Treat it as gone so shutdown doesn't false-alarm.
    return not _is_zombie(pid)


def _is_zombie(pid: int) -> bool:
    try:
        out = subprocess.run(
            ["ps", "-o", "stat=", "-p", str(pid)],
            capture_output=True, text=True, check=False,
        )
    except FileNotFoundError as exc:
        logger.error("ps not available, cannot detect zombie for %d: %s", pid, exc)
        return False
    return out.stdout.strip().startswith("Z")
