#!/usr/bin/env python3
"""Generate swarm-config.json from config/coordinator.json + config/agents/*.json.

swarm-config.json is the ONE assembled roster, a gitignored build artifact:
edit per-agent files in DATA/config/agents/ (or a roster profile) and re-run.
Nothing else is written — no public/ mirror, no per-profile copies.

ROSTER PROFILES
---------------
Each agent is defined once, in DATA/config/agents/<name>.json. A profile in
DATA/config/rosters/<name>/ holds placement-only files (model, backend, port,
context, ...) for the agents it places differently; see
swarm_profiles.roster_agents. It exists because one GPU
cannot host every model at once: which models are resident is a deployment
choice, not a code change.

    build_swarm_config.py                       # default roster -> swarm-config.json
    build_swarm_config.py --list                # show available profiles
    build_swarm_config.py --profile NAME        # build + validate, write nothing
    build_swarm_config.py --profile NAME --activate     # -> swarm-config.json
    build_swarm_config.py --stock --output FILE # fresh, from tracked config only

Only --activate changes what the stack boots with: the proxy serves
<repo>/swarm-config.json as the default roster (proxy_routes.cpp:55) until a
/api/configure supersedes it with MATRIX_ACTIVE_CONFIG. A profile without
--activate is only built and checked, so a roster can be validated without
disturbing the one the stack runs.
"""
from __future__ import annotations

import argparse
import logging
import os
import sys
from pathlib import Path

_REPO = Path(__file__).resolve().parent.parent
for _layer in ("COMPUTE", "DATA"):  # orchestration, cari_store
    if str(_REPO / _layer) not in sys.path:
        sys.path.insert(0, str(_REPO / _layer))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from cari_store import SwarmConfigRepo  # noqa: E402
from cari_store.coord_config_repo import CoordConfigRepo  # noqa: E402
from orchestration.model_dir import default_model_dir as _default_model_dir  # noqa: E402
from roster_load import (  # noqa: E402,F401  (re-exported: callers and tests use them here)
    AGENT_INTERNAL_KEYS, agents_dir_for, agents_for_dist, clean_agent, load_agents, load_roster,
)
from swarm_profiles import (  # noqa: E402
    ENGINES, MIXED, ROSTERS_SUBDIR, list_profiles, profile_engine,
    mlx_unsupported_reason, read_default_profile, resolve_engine, safe_profile as _safe_profile,
    write_default_profile,
)

os.environ.setdefault("MATRIX_MODEL_DIR", _default_model_dir())

logging.basicConfig(level=logging.INFO, format="[build_swarm_config] %(message)s")
log = logging.getLogger(__name__)

DEFAULT_ROOT = Path(__file__).resolve().parent.parent


# Profile discovery, engine detection and the default markers live in
# swarm_profiles.py — imported above. This module only assembles the monolith.


def safe_profile(name: str) -> str:
    """Validate a profile name, exiting on anything path-shaped."""
    checked = _safe_profile(name)
    if checked is None:
        log.error("invalid profile name (no path separators allowed): %r", name)
        sys.exit(2)
    return checked


def build(root: Path, profile: str | None = None) -> dict:
    """Assemble the monolith. The coordinator/ui/rag sections are shared across
    profiles — a profile varies the agent roster only, never the control plane."""
    coord = CoordConfigRepo.in_project(root).load()  # logs and raises on a bad file
    out: dict = {
        "agents": load_roster(root, profile),
        "coordinator": coord.get("coordinator", {}),
        "ui": coord.get("ui", {}),
    }
    if "rag" in coord:
        out["rag"] = coord["rag"]
    return out


# Sections a profile must NOT touch. The live swarm-config.json accumulates
# modes and presets saved through the coordinator at runtime — its coordinator
# block is an order of magnitude larger than the one DATA/config/coordinator.json
# generates. Overwriting it on a roster switch would silently delete every saved
# mode and preset, so activation swaps `agents` and leaves these alone.
CONTROL_PLANE_SECTIONS = ("coordinator", "ui", "rag")


def activate(root: Path, config: dict) -> None:
    """Install `config`'s roster as the boot roster, preserving the live control
    plane. Every write of swarm-config.json goes through here — stock included."""
    repo = SwarmConfigRepo.in_project(root)
    # Hold the file lock from the read of the live control plane through the
    # replace, so a roster edit cannot land in between and be dropped.
    with repo.exclusive():
        merged = dict(config)
        if repo.exists():
            try:
                live = repo.load()  # schema-checked; logs the reason itself
            except (OSError, ValueError):
                log.error("swarm-config.json exists but is unreadable — refusing to "
                          "overwrite it and lose saved modes/presets. Fix or move it, "
                          "then re-run.")
                sys.exit(1)
            for section in CONTROL_PLANE_SECTIONS:
                if section in live:
                    merged[section] = live[section]
            kept = [s for s in CONTROL_PLANE_SECTIONS if s in live]
            log.info("preserved live %s from swarm-config.json (%d modes, %d presets)",
                     "/".join(kept),
                     len(live.get("coordinator", {}).get("modes", {}) or {}),
                     len(live.get("coordinator", {}).get("presets", {}) or {}))
        else:
            log.info("no existing swarm-config.json — writing control plane from "
                     "DATA/config/coordinator.json")
        repo.save(merged)  # validated, atomic (temp + fsync + rename)
    log.info("wrote %s", repo.path.relative_to(root))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT,
                        help="repo root (default: parent of this script)")
    parser.add_argument("--profile", metavar="NAME", default=None,
                        help="build from DATA/config/rosters/NAME/ instead of "
                             "DATA/config/agents/ (built and checked; see --activate)")
    parser.add_argument("--activate", action="store_true",
                        help="with --profile: write it to swarm-config.json, making "
                             "this profile what the stack boots with")
    parser.add_argument("--list", action="store_true", dest="do_list",
                        help="list available roster profiles and exit")
    parser.add_argument("--set-default", metavar="NAME", default=None,
                        help="record NAME as the profile used when --profile is "
                             "omitted, then exit")
    parser.add_argument("--stock", action="store_true",
                        help="ignore the default profile and build from "
                             "DATA/config/agents/")
    parser.add_argument("--engine", metavar="ID", default=None,
                        choices=list(ENGINES),
                        help="select the stack-wide inference engine "
                             f"({'|'.join(ENGINES)}); resolves to that engine's "
                             "roster profile and activates it")
    parser.add_argument("--output", type=Path, metavar="FILE", default=None,
                        help="write a fresh build (stock, or --profile) to FILE from "
                             "tracked config only — never reads or writes the live "
                             "swarm-config.json, nor the default marker. For dist.")
    args = parser.parse_args(argv)
    root = args.root.resolve()

    if args.output:
        if args.engine or args.activate or args.set_default:
            log.error("--output takes only --stock or --profile")
            return 2
        profile = safe_profile(args.profile) if args.profile else None
        config = build(root, profile)
        config["agents"] = agents_for_dist(root, config["agents"])
        SwarmConfigRepo(args.output).save(config)  # validated, atomic
        log.info("wrote %s: %d agents (%s)", args.output, len(config["agents"]),
                 f"profile {profile}" if profile else "stock")
        return 0

    if args.set_default:
        name = safe_profile(args.set_default)
        if not (root / ROSTERS_SUBDIR / name).is_dir():
            available = [n for n, _, _ in list_profiles(root)]
            log.error("no such profile %r; available: %s", name,
                      ", ".join(available) if available else "(none)")
            return 2
        engine = write_default_profile(root, name)
        log.info("default profile set to %r (engine: %s)", name, engine)
        return 0

    if args.do_list:
        profiles = list_profiles(root)
        if not profiles:
            log.info("no profiles defined (expected directories under %s)",
                     ROSTERS_SUBDIR)
            return 0
        active = SwarmConfigRepo.in_project(root)
        active_agents = None
        if active.exists():
            try:
                active_agents = len(active.agents())
            except (OSError, ValueError) as exc:  # informational only, never fatal
                log.warning("cannot count agents in %s: %s", active.path, exc)
                active_agents = None
        default = read_default_profile(root)
        log.info("roster profiles under %s:", ROSTERS_SUBDIR)
        log.info("  %-12s %-7s %-6s", "PROFILE", "ENGINE", "AGENTS")
        for name, count, engine in profiles:
            log.info("  %-12s %-7s %2d    %s", name, engine, count,
                     "<- default" if name == default else "")
        if default is None:
            log.info("  (no default set — bare invocations use DATA/config/agents/)")
        active_engine = profile_engine(root, default) if default else "-"
        log.info("stack engine: %s", active_engine)
        log.info("active swarm-config.json: %s",
                 f"{active_agents} agents" if active_agents is not None
                 else "absent or unreadable")
        return 0

    # Resolution order: explicit --profile, then --engine, then --stock, then the
    # recorded default, then the historical DATA/config/agents/ roster.
    implicit_default = False
    if args.profile:
        profile = safe_profile(args.profile)
    elif args.engine:
        profile, why = resolve_engine(root, args.engine)
        if profile is None:
            log.error("cannot select engine %r: %s", args.engine, why)
            return 2
        log.info("engine %r -> profile %r (%s)", args.engine, profile, why)
    elif args.stock:
        profile = None
    else:
        profile = read_default_profile(root)
        implicit_default = profile is not None

    config = build(root, profile)
    n = len(config["agents"])

    # Before anything is written or spawned: an MLX agent on a host without MLX
    # would only fail later, as an opaque spawn error from the proxy.
    mlx_agents = [a.get("name") for a in config["agents"]
                  if "mlx" in (a.get("backend"), a.get("engine"))]
    if mlx_agents and mlx_unsupported_reason():
        log.error("roster %r has MLX agents (%s): %s", profile or "stock",
                  ", ".join(map(str, mlx_agents)), mlx_unsupported_reason())
        return 2

    if profile is None:
        # Not emit(): rewriting the whole file from coordinator.json deleted every
        # mode and preset saved at runtime. Stock swaps the roster like a profile.
        activate(root, config)
        log.info("stock roster (DATA/config/agents/): %d agents", n)
        return 0

    # A bare invocation that resolved through the default marker installs it —
    # that is what "default" has to mean, or the setting would do nothing.
    # --engine likewise: selecting the stack engine is an instruction, not a query.
    if args.activate or implicit_default or args.engine:
        activate(root, config)
        # --engine makes the choice sticky, so the next bare launch keeps it.
        if args.engine:
            write_default_profile(root, profile)
        how = "default profile" if implicit_default else "profile"
        log.info("%s %r ACTIVE: %d agents on engine %s — restart the stack to apply",
                 how, profile, n, profile_engine(root, profile))
    else:
        log.info("profile %r OK: %d agents on engine %s (nothing written; pass --activate)",
                 profile, n, profile_engine(root, profile))
    return 0


if __name__ == "__main__":
    sys.exit(main())
