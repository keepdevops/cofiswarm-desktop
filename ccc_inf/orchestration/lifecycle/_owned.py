"""Which ports the stack binds, and which processes on them are ours.

The port sweeps in shutdown/launch used to kill whatever `lsof -ti :PORT`
returned. That list includes clients merely connected to the port (a browser
tab on the UI, anything polling the proxy) and any foreign listener that
happens to hold it — Docker Desktop, when it publishes a container's port.

Now only listening sockets are considered (_proc.lsof_pids_on_port), and a pid
is killed only if its command line marks it as this stack's own: this repo's
path, the binary dir, our llama-server slot marker, or one of our Python
services. Anything else is reported and left alone.
"""
from __future__ import annotations

import logging
import os
import re
import subprocess
from pathlib import Path
from typing import Mapping

from ._proc import lsof_pids_on_port

logger = logging.getLogger(__name__)

REPO = Path(__file__).resolve().parents[3]

# The proxy/coordinator are spawned as <bin_dir>/proxy with bin_dir defaulting
# to REPO/dist/bin, the shipped layout (see launch.py).
BIN_DIR = (os.environ.get("MATRIX_BIN_DIR", "").strip() or str(REPO / "dist" / "bin")).rstrip("/")

# llama-server: only OURS. Ours carry --slot-save-path <MATRIX_SLOTS_DIR> — the
# same marker the proxy's Shutdown (cpp_core/src/proxy_reap.h) and
# matrix-kill.sh match. `( |$)` stops the match at the directory so
# /tmp/matrix-slots2 is not ours.
SLOTS_DIR = os.environ.get("MATRIX_SLOTS_DIR", "").strip() or "/tmp/matrix-slots"


def ere_escape(text: str) -> str:
    """Escape POSIX ERE metacharacters (re.escape also escapes '-' etc., which
    ERE leaves undefined)."""
    return re.sub(r"([\\.^$|?*+()\[\]{}])", r"\\\1", text)


OWNED_LLAMA_PATTERN = rf"llama-server.*--slot-save-path {ere_escape(SLOTS_DIR)}( |$)"

# mlx_lm.server / vLLM: the proxy starts them as
# `python -X matrix_owner=<MATRIX_SLOTS_DIR> -m …` (cpp_core/src/proxy_reap.h).
# An mlx_lm.server another tool started, or a user's own mlx_lm run, has no marker.
OWNER_MARKER_PATTERN = rf"-X matrix_owner={ere_escape(SLOTS_DIR)}( |$)"

# Python services launched with `-m module` carry no repo path on their
# command line, so they are recognised by module/script name instead.
_OWNED_MODULES = (
    "orchestration.mlx_coordinator.sidecar",
    "orchestration.files.service",
    "rag-ingest-server.py",
)

# (env var, default) for every port the stack binds — the same names
# cofiswarm-desktop.mjs and launch.py read.
_PORT_ENV = (
    ("MATRIX_UI_PORT", 3000),
    ("MATRIX_PROXY_PORT", 3002),
    ("ORCH_SIDECAR_PORT", 3003),
    ("MATRIX_COORDINATOR_PORT", 8000),
    ("RAG_INGEST_PORT", 8001),
    ("FILES_SIDECAR_PORT", 8002),
)


def env_port(name: str, default: int, env: Mapping[str, str] | None = None) -> int:
    """Port from env, or the default. A malformed value is logged, not guessed."""
    raw = (os.environ if env is None else env).get(name, "").strip()
    if not raw:
        return default
    try:
        port = int(raw)
    except ValueError:
        logger.error("%s=%r is not a port number; using %d", name, raw, default)
        return default
    if not 0 < port < 65536:
        logger.error("%s=%d is out of range; using %d", name, port, default)
        return default
    return port


def stack_ports(env: Mapping[str, str] | None = None) -> list[int]:
    """Every port the stack binds, honouring the port overrides."""
    ports = [env_port(name, default, env) for name, default in _PORT_ENV]
    return list(dict.fromkeys(ports))


def command_line(pid: int) -> str | None:
    try:
        out = subprocess.run(
            ["ps", "-o", "command=", "-p", str(pid)],
            capture_output=True, text=True, check=False,
        )
    except FileNotFoundError as exc:
        logger.error("ps not available to identify pid %d: %s", pid, exc)
        return None
    return out.stdout.strip() or None


def process_cwd(pid: int) -> str | None:
    """Working directory of pid: /proc on Linux, lsof on macOS."""
    try:
        return os.readlink(f"/proc/{pid}/cwd")
    except FileNotFoundError:
        pass  # no /proc (macOS) or the pid is gone; lsof answers both
    except OSError as exc:
        logger.error("cannot read cwd of pid %d: %s", pid, exc)
        return None
    try:
        out = subprocess.run(
            ["lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"],
            capture_output=True, text=True, check=False,
        )
    except FileNotFoundError as exc:
        logger.error("no lsof to read cwd of pid %d: %s", pid, exc)
        return None
    for line in out.stdout.splitlines():
        if line.startswith("n"):
            return line[1:]
    return None


def is_owned(cmd: str) -> bool:
    """True if a command line belongs to this stack."""
    if f"{REPO}/" in cmd or f"{BIN_DIR}/" in cmd:
        return True
    if re.search(OWNED_LLAMA_PATTERN, cmd) or re.search(OWNER_MARKER_PATTERN, cmd):
        return True
    return any(m in cmd for m in _OWNED_MODULES)


def pid_is_owned(pid: int, *, by_cwd: bool = False) -> bool:
    """True if pid is ours by command line — or, with by_cwd, because it runs
    in this repo. `npm start` needs by_cwd: its argv names no path at all."""
    cmd = command_line(pid)
    if cmd is not None and is_owned(cmd):
        return True
    if by_cwd:
        cwd = process_cwd(pid)
        return cwd is not None and (cwd == str(REPO) or cwd.startswith(f"{REPO}/"))
    return False


def owned_pids_on_port(port: int) -> list[int]:
    """Listening pids on `port` that are ours. Foreign listeners are reported
    and excluded — the caller must never kill them."""
    owned = []
    for pid in lsof_pids_on_port(port):
        cmd = command_line(pid)
        if cmd is not None and is_owned(cmd):
            owned.append(pid)
            continue
        logger.warning("port %d held by pid %d, not a Cofiswarm process; leaving it: %s",
                       port, pid, cmd or "<unknown>")
        print(f"  ! port {port} held by pid {pid}, not ours — leaving it ({cmd or 'unknown'})")
    return owned
