"""brewctl reap — kill ORPHANED llama-server processes while the stack is up.
An orphan is a *generation* llama-server whose --port is not referenced by any
live coordinator agent (GET /api/agents). These accumulate when /api/configure
respawns a model server on a fresh port and the old one — setsid-daemonized and
reparented to init — is never cleaned up, silently duplicating multi-GB model
weights in RAM (the 8084/8085/8086/8087 incident: ~17 GB wasted on 4 orphans).
Safety rails:
  * Embeddings servers (llama-server --embeddings, e.g. nomic-embed on :8090)
    are NEVER agents but ARE legitimate, so they are always protected.
  * If the coordinator is unreachable we cannot tell live from orphan, so we
    refuse to reap anything (use `brewctl down` for a full teardown instead).
  * Dry-run (apply=False) prints the plan without killing.
"""
from __future__ import annotations
import json
import logging
import os
import re
import urllib.request
from ._proc import kill_pids, pgrep_pids
from .check import MODEL_RE, PORT_RE, _ps_command, _ps_rss_mb
logger = logging.getLogger(__name__)
EMBEDDINGS_RE = re.compile(r"--embeddings?\b")
def _live_agent_ports() -> set[int] | None:
    """Ports backing live coordinator agents, or None if it is unreachable."""
    port = os.environ.get("MATRIX_COORDINATOR_PORT", "3002")
    url = f"http://127.0.0.1:{port}/api/agents"
    try:
        with urllib.request.urlopen(url, timeout=5) as resp:
            agents = json.loads(resp.read().decode())
    except Exception as exc:
        logger.error("reap: GET %s failed: %s", url, exc)
        return None
    ports: set[int] = set()
    for a in agents:
        try:
            ports.add(int(a.get("port")))
        except (TypeError, ValueError):
            continue
    return ports
def run_reap(apply: bool = True) -> int:
    live = _live_agent_ports()
    if live is None:
        print("Coordinator unreachable — cannot tell live servers from orphans.")
        print("Refusing to reap. Use `brewctl down` for a full teardown instead.")
        return 1
    pids = pgrep_pids("llama-server")
    orphans: list[tuple[int, int, str, int]] = []  # (pid, port, model, rss_mb)
    kept = 0
    for pid in pids:
        cmd = _ps_command(pid)
        if EMBEDDINGS_RE.search(cmd):
            kept += 1  # embeddings model is never an agent but always legit
            continue
        port_m = PORT_RE.search(cmd)
        port = int(port_m.group(1)) if port_m else None
        if port is not None and port in live:
            kept += 1
            continue
        model_m = MODEL_RE.search(cmd)
        orphans.append((pid, port if port is not None else -1,
                        model_m.group(1) if model_m else "-", _ps_rss_mb(pid)))
    print("=" * 60)
    print(f"live agent ports: {sorted(live)}")
    print(f"llama-server processes: {len(pids)}  "
          f"kept: {kept}  orphaned: {len(orphans)}")
    if not orphans:
        print("No orphaned llama-servers. Nothing to reap.")
        print("=" * 60)
        return 0
    freed_mb = sum(o[3] for o in orphans)
    print(f"{'Reaping' if apply else 'WOULD reap'} {len(orphans)} orphan(s), "
          f"freeing ~{freed_mb / 1024:.1f} GB:")
    for pid, port, model, rss in orphans:
        print(f"  pid={pid:<7} port={port:<6} {rss / 1024:>5.1f} GB  {model}")
    if not apply:
        print("\ndry run — re-run without --dry-run to kill")
        print("=" * 60)
        return 0
    survivors = kill_pids([o[0] for o in orphans])
    if survivors:
        logger.error("reap: could not kill orphans: %s", survivors)
        print(f"! still alive after SIGKILL: {survivors}")
        return 1
    print(f"Reaped {len(orphans)} orphan(s), freed ~{freed_mb / 1024:.1f} GB.")
    print("=" * 60)
    return 0
