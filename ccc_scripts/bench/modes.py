"""Coordinator dispatch-mode benchmark — flat / pipeline / cascade / router.

Measured through `POST /api/architect/stream` on the coordinator, so a row here
covers the whole path: mode dispatch, fan-out, every agent's generation, and the
synthesis step where the mode has one.

Why the roster is pinned
------------------------
The four modes do NOT ship with the same roster. `flat` is typically configured
down to a couple of agents while the others fall through to the full roster, so
benchmarking them as-configured compares roster sizes and calls the result a
comparison of topologies. This module pins one roster across all four modes,
which is the only way the numbers mean what the table says they mean.

That pin is a WRITE to live coordinator state, persisted into swarm-config.json.
`snapshot()` captures the prior per-mode rosters and the active mode, and
`restore()` puts them back — including the distinction between "explicitly set
to []" and "no override at all", which are different states. `run()` restores in
a finally block so an interrupted benchmark does not leave the stack rewritten.

CPU-pinned agents are excluded by default (`--include-cpu` opts back in): a 14B
reasoner at ~5 tok/s dominates every mode's wall clock, so leaving it in
measures that one agent rather than the dispatch topology. On macOS the proxy
lifts the pin at spawn, so nothing is excluded there (targets.cpu_pinned).
"""
from __future__ import annotations

import json
import logging
from typing import Any

from . import netio
from .targets import backend_of, cpu_pinned, load_agents

logger = logging.getLogger(__name__)

HOST = "127.0.0.1"
PORT = 8000
MODES = ("flat", "pipeline", "cascade", "router")

PROMPTS: dict[str, str] = {
    "short": "What is a race condition?",
    "medium": (
        "Review this function for correctness and thread-safety:\n\n"
        "def get_or_create(cache, key, factory):\n"
        "    if key not in cache:\n"
        "        cache[key] = factory()\n"
        "    return cache[key]\n"
    ),
    "long": (
        "We run a multi-agent LLM coordinator on a single GPU. Four "
        "llama.cpp servers share the card: a 7B coder serving four agents, a "
        "3.8B general model serving seven, a 1B router classifier, and a 14B "
        "reasoner pinned to CPU. Requests fan out in parallel and a synthesizer "
        "reduces the outputs. Under concurrent load we see tail-latency spikes "
        "and occasional KV-cache eviction. Propose a diagnosis plan and the "
        "three highest-leverage fixes, with the tradeoffs of each."
    ),
}


def snapshot(host: str = HOST, port: int = PORT) -> dict:
    """Capture per-mode config + active mode so restore() can be exact.

    `synthesizer` is captured alongside the roster because pin_roster writes it,
    and a restore that only put `agents` back would leave a synthesizer key on
    modes that never had one. That is not hypothetical — it is what an earlier
    version of this module did.
    """
    state: dict[str, Any] = {"modes": {}, "active": None}
    for mode in MODES:
        data = netio.get_json(host, port, f"/api/modes/{mode}/agents")
        state["modes"][mode] = {
            "configured_agents": data.get("configured_agents") or [],
            "explicit": bool(data.get("explicit")),
            # None means "the key was absent", which restore reproduces by
            # sending null (the documented erase).
            "synthesizer": data.get("synthesizer"),
        }
    state["active"] = netio.get_json(host, port, "/api/modes/active").get("mode")
    logger.info("captured mode state: %s", json.dumps(state))
    return state


def restore(state: dict, host: str = HOST, port: int = PORT) -> None:
    """Put the coordinator back exactly as snapshot() found it.

    `agents: []` is the documented way to clear an override, so a mode that had
    no override is restored by sending an empty list — not by skipping it, which
    would leave the benchmark's pin in place. `synthesizer: null` likewise erases
    the key rather than setting it to an empty string.
    """
    for mode, prior in state.get("modes", {}).items():
        agents = prior["configured_agents"] if prior["explicit"] else []
        body: dict[str, Any] = {"agents": agents,
                                "synthesizer": prior.get("synthesizer")}
        status, resp = netio.request(host, port, "PUT",
                                     f"/api/modes/{mode}/agents", body)
        if status != 200:
            logger.error("RESTORE FAILED for %s: HTTP %s %s", mode, status, resp[:200])
        else:
            logger.info("restored %s -> agents=%s synthesizer=%s",
                        mode, agents or "(no override)",
                        prior.get("synthesizer") or "(none)")
    active = state.get("active")
    if active:
        status, body = netio.request(host, port, "POST", "/api/modes/active",
                                     {"mode": active})
        if status != 200:
            logger.error("RESTORE FAILED for active mode: HTTP %s %s", status, body[:200])
        else:
            logger.info("restored active mode -> %s", active)


def default_roster(config_path, include_cpu: bool = False,
                   size: int = 6) -> list[str]:
    """Pick a fixed roster: GPU-resident agents, plus `synthesis` for the reducer.

    `synthesis` is mandatory — cascade and pipeline both end with a reduce step,
    and without a synthesizer in the roster those two modes measure a different
    topology than the one they are named for.
    """
    agents = load_agents(config_path)
    picked: list[str] = []
    for agent in agents:
        name = agent.get("name")
        if not name:
            continue
        if cpu_pinned(agent.get("extra_args"), backend_of(agent)) and not include_cpu:
            logger.info("excluding CPU-pinned agent %r from the fixed roster", name)
            continue
        picked.append(name)
    roster = [a for a in picked if a != "synthesis"][: max(1, size - 1)]
    if "synthesis" in picked:
        roster.append("synthesis")
    return roster


def pin_roster(mode: str, roster: list[str], host: str = HOST,
               port: int = PORT) -> dict:
    body: dict[str, Any] = {"agents": roster}
    if "synthesis" in roster:
        body["synthesizer"] = "synthesis"
    # Deliberately does NOT set max_select. The PUT handler has no erase path for
    # it (`if (has_max) cfg["max_select"] = v`, no branch that removes the key),
    # so writing it would be a permanent edit to the operator's config that
    # restore() could not undo. The benchmark leaves routing breadth as found.
    status, text = netio.request(host, port, "PUT", f"/api/modes/{mode}/agents", body)
    if status != 200:
        raise RuntimeError(f"pinning roster on {mode} failed: HTTP {status} {text[:200]}")
    return json.loads(text)


def run_once(mode: str, prompt: str, session_id: str, host: str = HOST,
             port: int = PORT, timeout: float = 600.0) -> dict:
    """One end-to-end run through the coordinator; parses the mode's SSE events."""
    status, text = netio.request(host, port, "POST", "/api/modes/active",
                                 {"mode": mode})
    if status != 200:
        raise RuntimeError(f"activating {mode} failed: HTTP {status} {text[:200]}")

    body = {"prompt": prompt, "session_id": session_id,
            "temperature": 0.7, "followup": False}
    ttfb: float | None = None
    elapsed = 0.0
    chars_by_agent: dict[str, int] = {}
    agents_done: list[str] = []
    stages = 0
    selected: list[str] | None = None
    errors: list[str] = []
    metrics: dict | None = None

    try:
        for elapsed, event, data in netio.sse_events(host, port,
                                                     "/api/architect/stream",
                                                     body, timeout=timeout):
            if event == "token":
                if ttfb is None:
                    ttfb = elapsed
                try:
                    frame = json.loads(data)
                    name = frame.get("agent", "?")
                    chars_by_agent[name] = (chars_by_agent.get(name, 0)
                                            + len(frame.get("delta", "")))
                except json.JSONDecodeError:
                    errors.append(f"unparseable token frame: {data[:100]}")
            elif event == "agent_done":
                try:
                    agents_done.append(json.loads(data).get("agent"))
                except json.JSONDecodeError:
                    errors.append(f"unparseable agent_done: {data[:100]}")
            elif event == "stage":
                stages += 1
            elif event == "selected":
                try:
                    selected = json.loads(data).get("agents")
                except json.JSONDecodeError:
                    errors.append(f"unparseable selected: {data[:100]}")
            elif event == "error":
                errors.append(data[:300])
            elif event == "metrics":
                try:
                    metrics = json.loads(data)
                except json.JSONDecodeError:
                    errors.append("unparseable metrics frame")
    except (netio.HttpError, OSError) as exc:
        errors.append(str(exc))
        logger.warning("%s run failed: %s", mode, exc)

    # Coordinator-side token counts, when the metrics frame arrived. Authoritative
    # where present; character counts are the fallback and are labelled as such.
    tokens = sum(m.get("completion_tokens", 0) for m in (metrics or {}).values())
    return {
        "mode": mode,
        "ttfb_s": ttfb,
        "total_s": elapsed or None,
        "chars": sum(chars_by_agent.values()),
        "completion_tokens": tokens or None,
        "tok_s": (tokens / elapsed) if (tokens and elapsed > 0) else None,
        "agents_done": len(agents_done),
        "agent_names": agents_done,
        "stages": stages,
        "selected": selected,
        "errors": errors,
    }


def run(config_path, reps: int = 3, only: tuple[str, ...] = MODES,
        include_cpu: bool = False, host: str = HOST, port: int = PORT,
        warmup: bool = True) -> list[dict]:
    """Benchmark each mode at a fixed roster, restoring prior state unconditionally."""
    roster = default_roster(config_path, include_cpu=include_cpu)
    logger.info("fixed roster for all modes: %s", roster)

    state = snapshot(host, port)
    rows: list[dict] = []
    try:
        for mode in only:
            pinned = pin_roster(mode, roster, host, port)
            logger.info("=== %s === roster pinned to %s", mode, pinned.get("agents"))

            if warmup:
                warm = run_once(mode, PROMPTS["short"], f"bench-warm-{mode}",
                                host, port)
                logger.info("  warmup: %.1fs, %d agents",
                            warm["total_s"] or 0, warm["agents_done"])

            for pname, ptext in PROMPTS.items():
                for rep in range(1, reps + 1):
                    row = run_once(mode, ptext, f"bench-{mode}-{pname}-{rep}",
                                   host, port)
                    row.update(prompt=pname, rep=rep, roster_size=len(roster))
                    rows.append(row)
                    logger.info("  %s %s rep%d: ttfb=%.2fs total=%.2fs agents=%d",
                                mode, pname, rep, row["ttfb_s"] or -1,
                                row["total_s"] or -1, row["agents_done"])
    finally:
        # Unconditional: an interrupted benchmark must not leave the operator's
        # rosters overwritten with the benchmark's pin.
        restore(state, host, port)
    return rows
