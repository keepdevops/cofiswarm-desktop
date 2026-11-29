"""Load agent files and assemble a roster (stock or profile) for build_swarm_config.

Split out of build_swarm_config.py to keep it under the size limit. The merge of
a profile onto the stock agents is swarm_profiles.roster_agents(); this module
validates and cleans what it returns.
"""
from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

from cari_store import AgentsRepo, SwarmConfigRepo
from swarm_profiles import ROSTERS_SUBDIR, STOCK_SUBDIR, list_profiles, roster_agents

log = logging.getLogger("build_swarm_config")

# Keys stripped from per-agent files when assembling the monolith.
# (They exist for the per-agent loader, not the flat schema.)
AGENT_INTERNAL_KEYS = {"agent_id"}

# Filled from the stock agent only when the live roster left them out.
# A value the live file set, including "", is kept.
_DIST_FILL = ("description", "system_prompt", "tags", "max_tokens", "read_timeout_secs")


def agents_dir_for(root: Path, profile: str | None) -> Path:
    """Where this run reads its per-agent files from."""
    if profile is None:
        return root / "DATA/config" / "agents"
    d = root / ROSTERS_SUBDIR / profile
    if not d.is_dir():
        available = [n for n, _, _ in list_profiles(root)]
        log.error("no such profile %r (looked in %s)", profile, d)
        log.error("available profiles: %s",
                  ", ".join(available) if available else "(none defined)")
        sys.exit(2)
    return d


def clean_agent(path: Path, data: dict) -> dict:
    """Strip internal keys and expand ${VARS} in model/extra_args. Exits on a
    bad file: a roster that cannot be resolved must not reach the proxy."""
    if "name" not in data:
        log.error("%s missing 'name' field", path)
        sys.exit(1)
    cleaned = {k: v for k, v in data.items() if k not in AGENT_INTERNAL_KEYS}
    if isinstance(cleaned.get("model"), str):
        expanded = os.path.expandvars(os.path.expanduser(cleaned["model"]))
        if "$" in expanded:
            log.error("%s: unresolved env var in model path: %s", path, cleaned["model"])
            sys.exit(1)
        cleaned["model"] = expanded
    # extra_args gets the same treatment as model, for the same reason: it
    # carries paths now (llama.cpp's --spec-draft-model), and an absolute
    # /opt/cofiswarm-desktop/... path must not be committed to a tracked roster any more
    # than the model field's would be. Unexpanded, ${MATRIX_MODEL_DIR} would
    # reach llama-server literally and the spawn would fail at load.
    if isinstance(cleaned.get("extra_args"), list):
        out_args = []
        for arg in cleaned["extra_args"]:
            if not isinstance(arg, str):
                out_args.append(arg)
                continue
            expanded = os.path.expandvars(os.path.expanduser(arg))
            if "$" in expanded:
                log.error("%s: unresolved env var in extra_args: %s", path, arg)
                sys.exit(1)
            out_args.append(expanded)
        cleaned["extra_args"] = out_args
    return cleaned


def _finish(agents: list[dict], where: Path) -> list[dict]:
    if not agents:
        log.error("no agent files under %s", where)
        sys.exit(1)
    agents.sort(key=lambda a: a["name"])
    return agents


def load_agents(agents_dir: Path) -> list[dict]:
    """Every agent file in one directory, cleaned (the stock roster's shape)."""
    if not agents_dir.is_dir():
        log.error("agents directory missing: %s", agents_dir)
        sys.exit(1)
    try:
        loaded = AgentsRepo(agents_dir).load_all()  # inlines system_prompt_file
    except (OSError, ValueError) as exc:  # the repo has logged the detail
        log.error("cannot load agents from %s: %s", agents_dir, exc)
        sys.exit(1)
    return _finish([clean_agent(p, d) for p, d in loaded], agents_dir)


def load_roster(root: Path, profile: str | None) -> list[dict]:
    """The stock agents, with PROFILE's placement where it has one."""
    agents_dir_for(root, profile)  # exits with the available profiles if unknown
    try:
        entries = roster_agents(root, profile)
    except (OSError, ValueError) as exc:  # JSONDecodeError is a ValueError
        log.error("cannot assemble roster %s: %s", profile or "(stock)", exc)
        sys.exit(1)
    return _finish([clean_agent(p, d) for p, d in entries], root / STOCK_SUBDIR)


def agents_for_dist(root: Path, stock: list[dict]) -> list[dict]:
    """Agents for dist/config/default.json.

    A live swarm-config.json's agents are what ships: their descriptions,
    prompts and the rest of each record. A field the live agent left out is
    filled from the stock agent of the same name. No live file means the stock
    roster. The caller keeps coordinator/ui/rag from tracked config.
    """
    repo = SwarmConfigRepo.in_project(root)
    if not repo.exists():
        log.info("no swarm-config.json — dist roster is the stock agents")
        return stock
    try:
        live = repo.load()
    except (OSError, ValueError):
        log.error("swarm-config.json exists but is unreadable — refusing to "
                  "build a dist roster without its agent descriptions")
        sys.exit(1)
    agents = live.get("agents")
    if not isinstance(agents, list) or not agents:
        log.error("swarm-config.json has no agents — refusing to build a dist "
                  "roster without them")
        sys.exit(1)
    stock_by = {a.get("name"): a for a in stock}
    kept: list[dict] = []
    for agent in agents:
        if not isinstance(agent, dict) or not isinstance(agent.get("name"), str) or not agent["name"]:
            log.error("swarm-config.json has an agent with no name — refusing to build dist")
            sys.exit(1)
        merged = dict(agent)
        base = stock_by.get(agent["name"])
        if base:
            for key in _DIST_FILL:
                if merged.get(key) is None and key in base:
                    merged[key] = base[key]
        kept.append(merged)
    kept.sort(key=lambda a: a["name"])
    log.info("kept %d agents from swarm-config.json (descriptions, prompts, and the rest)",
             len(kept))
    return kept
