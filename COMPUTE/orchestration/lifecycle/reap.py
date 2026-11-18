"""brewctl reap — kill model servers that no live agent is using.

The proxy daemonizes every engine (proxy_configure_spawn_detach.h), so a
llama-server outlives the proxy that spawned it. `brewctl down` kills what its
patterns match, but a server that reparented to init after a crashed proxy or a
closed terminal keeps multi-GB of model weights resident — the orphaned-server
RAM leak. This is the sweep for that.

"Orphaned" is decided against the LIVE roster, not the last config written to
disk: the coordinator's /api/agents lists the agents running right now, and a
model server on a port no live agent uses is by definition serving nobody.

Three roster states, deliberately treated differently:

  * coordinator not answering — nothing is live, so every model server is an
    orphan. This is the flagship case: a sweep after `brewctl down`.
  * coordinator answering with a usable roster — kill only the servers whose
    port is absent from it. This is what makes reap safe to run mid-session.
  * coordinator answering WITHOUT a usable roster — it returns 503 until
    something POSTs /api/configure, and /api/configure spawns engines before the
    coordinator has them. Killing there would shoot down servers that are still
    being brought up, so this state kills nothing and says so.

In all three, a server this stack did not start is never a target. Other tools
run mlx_lm and llama-server too, so a name and a port do not make it ours: it is
listed, reported and left running (_owned.py decides).
"""
from __future__ import annotations

import json
import logging
import os
import re
import urllib.error
import urllib.request
from typing import NamedTuple

from ._owned import pid_is_owned
from ._proc import kill_pids, pgrep_pids, ps_command, ps_rss_mb

logger = logging.getLogger(__name__)

# The engine kinds the proxy spawns (proxy_configure_spawn.cpp) and sweeps before
# a reconfigure (proxy_configure_kill_prepare.cpp). Kept deliberately in step
# with shutdown.PATTERNS — anything that holds model weights belongs here, not
# just llama-server, or an MLX orphan survives every sweep on a Mac.
SERVER_PATTERNS = (
    "llama-server",
    "llama_cpp.server",
    "mlx_lm",
    "vllm.entrypoints",
    # vLLM's engine worker REWRITES its process title to "VLLM::EngineCore", so
    # its command line contains no trace of "vllm.entrypoints". Killing only the
    # API server left this orphaned to init still holding the model — the whole
    # 11.1 GB of a 12 GB card — and the next launch could not allocate. The
    # weights live HERE, not in the API server process.
    "VLLM::",
)

# Every engine is spawned with an explicit --port (proxy_configure_spawn_args.h);
# that port is the only thing tying a process back to an agent.
PORT_RE = re.compile(r"--port[=\s]+(\d+)")
MODEL_RE = re.compile(r"(models/\S+)")

_ROSTER_TIMEOUT_S = 5


class Roster(NamedTuple):
    """Live agent ports, plus whether they can be trusted to decide a kill."""
    ports: frozenset[int]
    trusted: bool
    why: str


class Server(NamedTuple):
    pid: int
    port: int | None  # None = no --port on the command line
    model: str
    rss_mb: int
    owned: bool  # False = another tool's server, which this sweep never touches
    embedding: bool = False  # the RAG embedding server: never an agent, never an orphan


def _roster_url() -> str:
    """/api/agents is a COORDINATOR route (coordinator_routes_core.cpp) — the
    proxy does not forward it. Default 8000 matches launch.py; brewctl's own
    `agents` subcommand defaults this same variable to 3002, which only works
    when the environment overrides it."""
    port = os.environ.get("MATRIX_COORDINATOR_PORT", "").strip() or "8000"
    return f"http://127.0.0.1:{port}/api/agents"


def _fetch_roster(url: str) -> Roster:
    try:
        with urllib.request.urlopen(url, timeout=_ROSTER_TIMEOUT_S) as resp:
            payload = json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        # An HTTP status proves the coordinator is UP and simply has no roster to
        # hand over yet. HTTPError is a URLError subclass, so it has to be caught
        # first — folded into the branch below it would read as "nothing is live"
        # and authorise a kill during bring-up.
        return Roster(frozenset(), False,
                      f"coordinator answered HTTP {exc.code} instead of an agent list")
    except (urllib.error.URLError, OSError) as exc:
        return Roster(frozenset(), True,
                      f"no coordinator on {url} ({exc}) — no agent is live")
    except ValueError as exc:
        return Roster(frozenset(), False, f"coordinator roster is not JSON: {exc}")

    if not isinstance(payload, list):
        return Roster(frozenset(), False,
                      f"coordinator roster is {type(payload).__name__}, expected a list")

    ports: set[int] = set()
    for agent in payload:
        try:
            ports.add(int(agent["port"]))
        except (KeyError, TypeError, ValueError):
            # One unreadable entry poisons the whole decision: its engine would
            # look portless and get reaped out from under a live agent.
            logger.error("roster entry has no usable port: %r", agent)
            return Roster(frozenset(), False,
                          "an agent in the roster has no usable port")
    listed = sorted(ports)
    return Roster(frozenset(ports), True,
                  f"{len(payload)} live agent(s) on ports {listed if listed else '(none)'}")


def _model_servers() -> list[Server]:
    pids = {pid for pattern in SERVER_PATTERNS for pid in pgrep_pids(pattern)}
    pids.discard(os.getpid())
    servers = []
    for pid in sorted(pids):
        cmd = ps_command(pid)
        if not cmd:
            continue  # exited between the pgrep and the ps
        port = PORT_RE.search(cmd)
        model = MODEL_RE.search(cmd)
        servers.append(Server(
            pid=pid,
            port=int(port.group(1)) if port else None,
            model=model.group(1) if model else "-",
            rss_mb=ps_rss_mb(pid),
            owned=pid_is_owned(pid),
            embedding="--embedding" in cmd.split(),
        ))
    return servers


def _print_table(rows: list[tuple[Server, str]]) -> None:
    print(f"{'PID':<8} {'PORT':<8} {'RAM (MB)':<10} {'STATE':<10} {'MODEL':<48}")
    print("-" * 86)
    for server, state in rows:
        port = server.port if server.port is not None else "-"
        print(f"{server.pid:<8} {port!s:<8} {server.rss_mb:<10} {state:<10} "
              f"{server.model:<48}")
    print("-" * 86)


def run_reap(apply: bool = True) -> int:
    print("--- MATRIX SWARM ORPHAN SWEEP" + ("" if apply else " (DRY RUN)") + " ---")
    servers = _model_servers()
    if not servers:
        print("no model server processes running — nothing to reap")
        return 0

    roster = _fetch_roster(_roster_url())
    print(f"live roster: {roster.why}")
    if not roster.trusted:
        logger.error("refusing to reap — %s", roster.why)
        print("REFUSING to kill anything: the control plane is up but its agent list")
        print("is unusable, so a live engine cannot be told from an orphan. The stack")
        print("may be mid-configure. Re-check with 'brewctl agents', or stop it with")
        print("'brewctl shutdown' and re-run this sweep.")
        return 1

    orphans, live, portless, foreign, embedders = [], [], [], [], []
    for server in servers:
        if server.embedding:
            # The RAG embedding server has a --port but no agent: without this
            # it would read as an orphan and RAG would lose its embedder.
            embedders.append(server)
        elif server.port is None:
            portless.append(server)
        elif not server.owned:
            foreign.append(server)
        elif server.port in roster.ports:
            live.append(server)
        else:
            orphans.append(server)

    _print_table([(s, "ORPHAN") for s in orphans]
                 + [(s, "in use") for s in live]
                 + [(s, "no port") for s in portless]
                 + [(s, "NOT OURS") for s in foreign]
                 + [(s, "RAG embed") for s in embedders])

    if foreign:
        logger.warning("leaving servers this stack did not start: %s", [s.pid for s in foreign])
        print(f"{len(foreign)} server(s) not started by this stack were LEFT RUNNING")

    for server in portless:
        # Never killed: no --port means this sweep cannot tie the process to an
        # agent, so it is not ours to reap. Usually a hand-started server —
        # EXCEPT vLLM's engine worker, which rewrites its title to
        # "VLLM::EngineCore" and carries no arguments at all while holding the
        # entire model. Its port lives on the API server process, not here.
        note = (" (vLLM engine worker — holds the weights; its port is on the"
                " API server process. 'brewctl down' stops it.)"
                if server.model == "-" and "VLLM::" in ps_command(server.pid)
                else "")
        logger.error("pid %d has no --port in its command line — left running%s",
                     server.pid, note)
    if portless:
        print(f"{len(portless)} server(s) with no --port were LEFT RUNNING "
              f"(not attributable to an agent — see the log lines above)")

    if not orphans:
        print(f"no orphans: {len(live)} model server(s) all belong to live agents")
        return 0

    freed = sum(s.rss_mb for s in orphans)
    if not apply:
        print(f"--dry-run: would kill {len(orphans)} orphan(s), freeing ~{freed} MB")
        return 0

    print(f"killing {len(orphans)} orphan(s), ~{freed} MB resident")
    survivors = kill_pids([s.pid for s in orphans])
    if survivors:
        logger.error("orphans still alive after SIGTERM+SIGKILL: %s", survivors)
        print(f"  ! still alive: {survivors}")
        return 1
    print(f"reaped {len(orphans)} orphan(s), ~{freed} MB freed")
    return 0
