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
from ..stack_defaults import owned_embed, owned_llama, owned_marker, slots_dir as _slots_dir
from ..stack_ports import PORT_ENV as _PORT_ENV, stack_port

logger = logging.getLogger(__name__)

REPO = Path(__file__).resolve().parents[3]

# The proxy/coordinator are spawned as <bin_dir>/proxy with bin_dir defaulting
# to REPO/dist/bin, the shipped layout (see launch.py).
BIN_DIR = (os.environ.get("MATRIX_BIN_DIR", "").strip() or str(REPO / "dist" / "bin")).rstrip("/")

def _default_slots_dir() -> str:
    """Directory cofiswarm-desktop creates. The relative path is in the table."""
    return _slots_dir()


SLOTS_DIR = os.environ.get("MATRIX_SLOTS_DIR", "").strip() or _default_slots_dir()


def ere_escape(text: str) -> str:
    """Escape POSIX ERE metacharacters (re.escape also escapes '-' etc., which
    ERE leaves undefined)."""
    return re.sub(r"([\\.^$|?*+()\[\]{}])", r"\\\1", text)


def _apply_slots(template: str) -> str:
    if "{slots}" not in template:
        logger.error("ownership pattern missing {slots}: %s", template)
        return template
    return template.replace("{slots}", ere_escape(SLOTS_DIR))


# Patterns come from DATA/config/stack-defaults.json. `( |$)` stops the match
# at the directory so a longer path with the same prefix is not ours.
OWNED_LLAMA_PATTERN = _apply_slots(owned_llama())
OWNER_MARKER_PATTERN = _apply_slots(owned_marker())

# The RAG embedding server (full._embed_server_up) is a llama-server but not an
# agent engine, so the proxy's sweeps (proxy_reap.h) must never stop it: the UI's
# Shutdown would take RAG down until the next `brewctl up`. It therefore does NOT
# carry the shared `--slot-save-path <slots>` marker — that pattern needs a space
# or end of line right after <slots> — but its own <slots>/embed directory
# (ownedEmbed in stack-defaults.json; matrix-kill.sh reads the same pattern).
EMBED_SLOTS_DIR = f"{SLOTS_DIR}/embed"
OWNED_EMBED_PATTERN = _apply_slots(owned_embed())

# Python services launched with `-m module` carry no repo path on their
# command line, so they are recognised by module/script name instead.
_OWNED_MODULES = (
    "orchestration.orchestrate.sidecar",
    "orchestration.mlx_coordinator.sidecar",
    "orchestration.files.service",  # removed sidecar; a pre-removal stack may still run it
    "rag-ingest-server.py",
)

def stack_ports(env: Mapping[str, str] | None = None) -> list[int]:
    """Every port the stack binds, honouring the port overrides."""
    ports = [stack_port(name, env) for name, _default in _PORT_ENV]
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
        logger.debug("no /proc entry for pid %d (macOS, or it exited); asking lsof", pid)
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
    if re.search(OWNED_EMBED_PATTERN, cmd):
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


def embed_server_pids(port: int) -> list[int]:
    """Listening pids on `port` that are this stack's RAG embedding server.

    Narrower than owned_pids_on_port: an agent engine is ours too, but reusing
    or killing one as "the embedder" would send embeddings to a chat model."""
    return [pid for pid in lsof_pids_on_port(port)
            if re.search(OWNED_EMBED_PATTERN, command_line(pid) or "")]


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
