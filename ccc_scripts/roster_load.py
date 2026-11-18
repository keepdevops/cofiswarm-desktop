"""Load agent files and assemble a roster (stock or profile) for build_swarm_config.

Split out of build_swarm_config.py to keep it under the size limit. The merge of
a profile onto the stock agents is swarm_profiles.roster_agents(); this module
validates and cleans what it returns.
"""
from __future__ import annotations

import json
import logging
import os
import sys
from pathlib import Path

from cari_store import AgentsRepo
from swarm_profiles import ROSTERS_SUBDIR, STOCK_SUBDIR, list_profiles, roster_agents

log = logging.getLogger("build_swarm_config")

# Keys stripped from per-agent files when assembling the monolith.
# (They exist for the per-agent loader, not the flat schema.)
AGENT_INTERNAL_KEYS = {"agent_id"}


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


def load_json(path: Path) -> dict:
    try:
        with path.open() as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError) as exc:
        log.error("failed to read %s: %s", path, exc)
        raise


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
