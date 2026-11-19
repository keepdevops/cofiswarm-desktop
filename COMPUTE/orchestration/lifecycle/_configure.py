"""Engine configuration — POST swarm-config.json to the proxy's /api/configure.

`brewctl up` starts the control plane (coordinator/proxy/sidecars/UI) but the
model engines (one llama-server / MLX backend per port group) are only spawned
when something POSTs the agent config to /api/configure. The UI normally does
this on load; doing it here means a headless `brewctl up` brings the engines up
too. The call is made idempotent — if every port group already reports healthy
we skip it, since repeated reconfigures can wedge the coordinator.
"""
from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable

from cari_store import SwarmConfigRepo

from . import vllm_arch

logger = logging.getLogger(__name__)

# /api/configure spawns engines and blocks until they pass health checks, which
# can take a while for the larger GGUFs on a cold model cache.
_CONFIGURE_TIMEOUT_S = 300
_PROXY_READY_TIMEOUT_S = 30


def _get_json(url: str, timeout: float) -> dict | None:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return json.loads(resp.read().decode())
    except (urllib.error.URLError, OSError, ValueError) as exc:
        logger.debug("GET %s failed: %s", url, exc)
        return None


def _proxy_answers(url: str, timeout: float) -> bool:
    """True if the proxy returned *any* HTTP response, error statuses included.

    Readiness here means "the HTTP server is accepting and serving", not "the
    request succeeded" — an error status still proves the proxy is up, whereas
    a refused connection does not. _get_json() cannot express that distinction:
    it folds HTTPError (a URLError subclass) into the same None as a dead
    socket, which is what made the old probe unable to tell them apart.
    """
    try:
        with urllib.request.urlopen(url, timeout=timeout):
            return True
    except urllib.error.HTTPError as exc:
        logger.debug("GET %s answered HTTP %s — proxy is up", url, exc.code)
        return True
    except (urllib.error.URLError, OSError) as exc:
        logger.debug("GET %s failed: %s", url, exc)
        return False


def _wait_for_proxy(base: str, deadline_loops: int) -> bool:
    """Poll the proxy until it answers (1s between attempts).

    Probes /api/configure/status, NOT /api/version. /api/version is forwarded to
    the coordinator, which stays offline ("Coordinator offline. Deploy a swarm
    configuration first.", HTTP 503) until something POSTs /api/configure — which
    is precisely what this function gates. Waiting on it was a deadlock: on a cold
    boot the engines could never start headlessly, only from the UI.
    /api/configure/status is served by the proxy itself and answers 200 with
    {"active": false, "ports": {}} while the coordinator is still down.
    """
    import time
    for _ in range(deadline_loops):
        if _proxy_answers(f"{base}/api/configure/status", timeout=2):
            return True
        time.sleep(1)
    return False


def _already_healthy(base: str) -> bool:
    status = _get_json(f"{base}/api/configure/status", timeout=3)
    if not status or status.get("active"):
        return False
    ports = status.get("ports")
    if not isinstance(ports, dict) or not ports:
        return False
    return all(state == "ready" for state in ports.values())


def configure_engines(store: SwarmConfigRepo, proxy_port: int,
                      vllm_check: Callable[[list], str | None] | None = None) -> bool:
    """Bring up the model engines via /api/configure. Returns True on success.

    Failures are logged loudly and surfaced to the operator but are non-fatal to
    the launch — the control plane is already up and the UI can retry.
    """
    base = f"http://127.0.0.1:{proxy_port}"
    config_path = store.path  # the deployed config, injected by the launcher

    if not store.exists():
        logger.error("swarm config not found at %s — skipping engine configure", config_path)
        print(f"WARNING: {config_path} missing — engines NOT started (UI can configure later).")
        return False

    print("Waiting for proxy before configuring engines ...")
    if not _wait_for_proxy(base, _PROXY_READY_TIMEOUT_S):
        logger.error("proxy at %s did not become ready within %ds", base, _PROXY_READY_TIMEOUT_S)
        print("WARNING: proxy not ready — engines NOT started (UI can configure later).")
        return False

    if _already_healthy(base):
        print("Engines already configured and healthy — skipping configure.")
        return True

    try:
        body = store.load_raw().encode("utf-8")
        parsed = json.loads(body)
    except (OSError, ValueError) as exc:
        logger.error("reading/parsing %s failed: %s", config_path, exc)
        print(f"WARNING: could not read {config_path} ({exc}) — engines NOT started.")
        return False

    if not isinstance(parsed.get("agents"), list) or not parsed["agents"]:
        logger.error("swarm-config.json has no non-empty 'agents' array — cannot configure")
        print("WARNING: swarm-config.json missing 'agents' — engines NOT started.")
        return False

    # A vLLM roster on a card the matrix-vllm build cannot drive fails only after
    # minutes of loading, as an opaque CUDA error. Ask the env once, up front.
    problem = (vllm_check or vllm_arch.roster_vllm_problem)(parsed["agents"])
    if problem:
        logger.error("vLLM roster refused before configure: %s", problem)
        print(f"ERROR: vLLM cannot run here: {problem}\nWARNING: engines NOT started.")
        return False

    print("Configuring model engines (spawning + health-checking, may take a minute) ...")
    req = urllib.request.Request(
        f"{base}/api/configure",
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=_CONFIGURE_TIMEOUT_S) as resp:
            result = json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")[:300]
        logger.error("/api/configure returned HTTP %s: %s", exc.code, detail)
        print(f"WARNING: engine configure failed (HTTP {exc.code}: {detail}).")
        return False
    except (urllib.error.URLError, OSError, ValueError) as exc:
        logger.error("/api/configure request failed: %s", exc)
        print(f"WARNING: engine configure failed ({exc}).")
        return False

    servers = result.get("servers", [])
    for s in servers:
        print(f"  engine :{s.get('port')} [{', '.join(s.get('agents', []))}] -> {s.get('model')}")
    print(f"Engines configured: {len(servers)} port group(s) ready.")
    return True
