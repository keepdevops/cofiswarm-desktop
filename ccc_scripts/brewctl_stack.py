"""brewctl's stack helpers: list live agents, select the roster before launch.

Split out of brewctl to keep it under the size limit. brewctl imports both
names back; they log under the "brewctl" logger as before.
"""
from __future__ import annotations

import json
import logging
import os
import urllib.request

logger = logging.getLogger("brewctl")


def _show_agents() -> int:
    port = os.environ.get("MATRIX_COORDINATOR_PORT", "3002")
    url = f"http://127.0.0.1:{port}/api/agents"
    try:
        with urllib.request.urlopen(url, timeout=5) as resp:
            agents = json.loads(resp.read().decode())
    except Exception as exc:
        logger.error("GET %s failed: %s", url, exc)
        return 1
    if not agents:
        print("(no agents)")
        return 0
    print(f"{'NAME':<16} {'ENGINE':<8} {'BACKEND':<10} {'INFERENCE':<14} PORT")
    for a in agents:
        print(f"{a.get('name','?'):<16} {a.get('engine','?'):<8} "
              f"{a.get('backend',''):<10} {a.get('inference_backend','(legacy)'):<14} "
              f"{a.get('port','?')}")
    return 0


def _select_roster(engine: str | None, profile: str | None) -> int:
    """Install the roster for ENGINE (or PROFILE) as swarm-config.json. 0 = ok.

    Engine selection is stack-wide, not per agent: vLLM claims its
    --gpu-memory-utilization slice of TOTAL VRAM up front and llama.cpp offloads
    into whatever is left, so two engines cannot share one card. Choosing an
    engine therefore means swapping the entire agent roster, which is what
    build_swarm_config does.

    Delegated rather than reimplemented: the resolution order, the "N profiles
    use this engine" ambiguity error, the preservation of the live
    coordinator/ui/rag sections, and the sticky .default / .default-<engine>
    markers must stay byte-identical to `build_swarm_config.py --engine`. Two
    copies of that logic would drift, and the failure mode is silent — the stack
    would come up on a different roster than the one it reports.

    With neither flag this is a no-op, so a bare `brewctl up` still leaves
    swarm-config.json untouched exactly as before.
    """
    if engine is None and profile is None:
        return 0
    if engine and profile:
        logger.error("pass --engine or --profile, not both: a profile already "
                     "fixes its engine")
        return 2

    # Imported here, not at module scope: build_swarm_config calls
    # logging.basicConfig() at import time. basicConfig only ever configures the
    # root logger once, so at module scope it would win and reformat every
    # brewctl log line. By now ours is already installed.
    import build_swarm_config  # noqa: E402,PLC0415

    argv = ["--engine", engine] if engine else ["--profile", profile, "--activate"]
    try:
        rc = build_swarm_config.main(argv)
    except SystemExit as exc:  # it exits directly on an unknown/unsafe name
        rc = int(exc.code or 0)
    if rc != 0:
        # Loud, because the alternative is worse than not starting: coming up on
        # whatever roster happened to be installed while reporting the requested
        # one.
        logger.error("roster selection failed (rc=%d) — stack NOT started", rc)
    return rc
