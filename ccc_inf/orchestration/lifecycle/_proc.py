"""Process helpers — thin wrappers around lsof/pgrep/kill for the lifecycle CLI."""
from __future__ import annotations

import logging
import os
import re
import signal
import subprocess
import time

logger = logging.getLogger(__name__)


def lsof_pids_on_port(port: int) -> list[int]:
    """PIDs LISTENING on a TCP port — not clients connected to it, which a bare
    `lsof -ti :PORT` also returns (a browser tab on the UI). lsof ships with
    macOS but is not guaranteed on a minimal Linux install, so fall back to ss
    (iproute2) then fuser — with none of them available, shutdown would
    silently leave ports bound. Callers that kill must filter the result
    through _owned.owned_pids_on_port."""
    try:
        out = subprocess.run(
            ["lsof", "-nP", "-t", f"-iTCP:{port}", "-sTCP:LISTEN"],
            capture_output=True, text=True, check=False,
        )
    except FileNotFoundError:
        return _ss_pids_on_port(port)
    return [int(p) for p in out.stdout.split() if p.strip().isdigit()]


def _ss_pids_on_port(port: int) -> list[int]:
    try:
        out = subprocess.run(
            ["ss", "-Htlnp", f"sport = :{port}"],
            capture_output=True, text=True, check=False,
        )
    except FileNotFoundError:
        return _fuser_pids_on_port(port)
    # ss prints users:(("proxy",pid=1234,fd=7)) — one entry per socket.
    return sorted({int(p) for p in re.findall(r"pid=(\d+)", out.stdout)})


def _fuser_pids_on_port(port: int) -> list[int]:
    # fuser cannot tell listeners from clients; the ownership filter in
    # _owned.owned_pids_on_port is what keeps foreign pids safe here.
    try:
        out = subprocess.run(
            ["fuser", "-n", "tcp", str(port)],
            capture_output=True, text=True, check=False,
        )
    except FileNotFoundError as exc:
        logger.error("no lsof, ss or fuser to inspect port %d: %s", port, exc)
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
            ["pgrep", "-f", "--", pattern],  # patterns may start with '-'
            capture_output=True, text=True, check=False,
        )
    except FileNotFoundError as exc:
        logger.error("pgrep not available: %s", exc)
        return []
    return [int(p) for p in out.stdout.split() if p.strip().isdigit()]


def _send(pids: list[int], sig: int) -> None:
    for pid in pids:
        try:
            os.kill(pid, sig)
        except ProcessLookupError:
            logger.debug("pid %d already gone before signal %s", pid, sig)
        except PermissionError as exc:
            logger.error("kill %d (%s): %s", pid, sig, exc)


def kill_pids(
    pids: list[int], *, term_wait: float = 3.0, kill_wait: float = 5.0,
) -> list[int]:
    """SIGTERM, wait up to term_wait seconds, then SIGKILL any survivors and
    poll up to kill_wait seconds for them to exit. GPU-backed workers
    (llama-server/Metal, mlx_lm) can take several seconds to tear down after
    SIGKILL, so a fixed short sleep produced false "still alive" reports.
    Returns the list of PIDs genuinely still alive after both signals."""
    if not pids:
        return []
    _send(pids, signal.SIGTERM)
    survivors = _poll_until_gone(pids, term_wait)
    if not survivors:
        return []
    _send(survivors, signal.SIGKILL)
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
            logger.debug("skipping ps line without a pid: %r", line)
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
