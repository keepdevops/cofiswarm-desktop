#!/usr/bin/env python3
"""Generate swarm-config.json from config/coordinator.json + config/agents/*.json.

The monolithic swarm-config.json (and its public/ copy) is a build artifact:
edit per-agent files in config/agents/ and re-run this script.

ROSTER PROFILES
---------------
A profile is an alternative agent roster living in ccc_config/rosters/<name>/,
same per-agent JSON schema as ccc_config/agents/. It exists because one GPU
cannot host every model at once: which models are resident is a deployment
choice, not a code change.

    build_swarm_config.py                       # default roster -> swarm-config.json
    build_swarm_config.py --list                # show available profiles
    build_swarm_config.py --profile coding      # -> swarm-config-coding.json
    build_swarm_config.py --profile coding --activate   # ALSO -> swarm-config.json

Only --activate changes what the stack boots with: the proxy serves
<repo>/swarm-config.json as the default roster (proxy_routes.cpp:55) until a
/api/configure supersedes it with MATRIX_ACTIVE_CONFIG. Generating a profile
without --activate is therefore a no-op for a running stack, by design — you
can build and inspect a roster without disturbing one.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import platform
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from swarm_profiles import (  # noqa: E402
    ROSTERS_SUBDIR, list_profiles, mlx_unavailable_reason,
    profile_engine, read_default_profile, resolve_engine,
    safe_profile as _safe_profile, selectable_engines, write_default_profile,
)


def _default_model_dir() -> str:
    """Fallback for MATRIX_MODEL_DIR, mirroring the C++ matrix_env.cpp defaults.

    Both branches must match cpp_core/src/matrix_env.cpp — the coordinator and
    these sidecars resolve model paths independently, so a disagreement sends
    them to different directories and the sidecars silently find no models.
    """
    if platform.system() == "Darwin":
        return "/Users/Shared/llama/models"
    return "/opt/matrix/models"


os.environ.setdefault("MATRIX_MODEL_DIR", _default_model_dir())

logging.basicConfig(level=logging.INFO, format="[build_swarm_config] %(message)s")
log = logging.getLogger(__name__)

DEFAULT_ROOT = Path(__file__).resolve().parent.parent

# Keys stripped from per-agent files when assembling the monolith.
# (They exist for the per-agent loader, not the flat schema.)
AGENT_INTERNAL_KEYS = {"agent_id"}

# Profile discovery, engine detection and the default markers live in
# swarm_profiles.py — imported above. This module only assembles the monolith.


def safe_profile(name: str) -> str:
    """Validate a profile name, exiting on anything path-shaped."""
    checked = _safe_profile(name)
    if checked is None:
        log.error("invalid profile name (no path separators allowed): %r", name)
        sys.exit(2)
    return checked


def agents_dir_for(root: Path, profile: str | None) -> Path:
    """Where this run reads its per-agent files from."""
    if profile is None:
        return root / "ccc_config" / "agents"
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


def load_agents(agents_dir: Path) -> list[dict]:
    if not agents_dir.is_dir():
        log.error("agents directory missing: %s", agents_dir)
        sys.exit(1)
    agents: list[dict] = []
    for path in sorted(agents_dir.glob("*.json")):
        data = load_json(path)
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
        # /opt/matrix/... path must not be committed to a tracked roster any more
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
        agents.append(cleaned)
    if not agents:
        log.error("no agent files under %s", agents_dir)
        sys.exit(1)
    agents.sort(key=lambda a: a["name"])
    return agents


def build(root: Path, profile: str | None = None) -> dict:
    """Assemble the monolith. The coordinator/ui/rag sections are shared across
    profiles — a profile varies the agent roster only, never the control plane."""
    coord = load_json(root / "ccc_config" / "coordinator.json")
    out: dict = {
        "agents": load_agents(agents_dir_for(root, profile)),
        "coordinator": coord.get("coordinator", {}),
        "ui": coord.get("ui", {}),
    }
    if "rag" in coord:
        out["rag"] = coord["rag"]
    return out


def emit(root: Path, payload: str, name: str) -> None:
    """Write <root>/<name> and mirror it into ccc_ui/public/ for the dev server."""
    out_file = root / name
    out_file.write_text(payload)
    log.info("wrote %s", out_file.relative_to(root))
    public_out = root / "ccc_ui" / "public" / name
    if public_out.parent.is_dir():
        shutil.copyfile(out_file, public_out)
        log.info("copied -> %s", public_out.relative_to(root))


# Sections a profile must NOT touch. The live swarm-config.json accumulates
# modes and presets saved through the coordinator at runtime — its coordinator
# block is an order of magnitude larger than the one ccc_config/coordinator.json
# generates. Overwriting it on a roster switch would silently delete every saved
# mode and preset, so activation swaps `agents` and leaves these alone.
CONTROL_PLANE_SECTIONS = ("coordinator", "ui", "rag")


def activate(root: Path, config: dict, profile: str) -> None:
    """Install `profile` as the boot roster, preserving the live control plane."""
    target = root / "swarm-config.json"
    merged = dict(config)
    if target.is_file():
        try:
            live = load_json(target)
        except Exception:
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
                 "ccc_config/coordinator.json")
    emit(root, json.dumps(merged, indent=2, sort_keys=True) + "\n", "swarm-config.json")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT,
                        help="repo root (default: parent of this script)")
    parser.add_argument("--profile", metavar="NAME", default=None,
                        help="build from ccc_config/rosters/NAME/ instead of "
                             "ccc_config/agents/; writes swarm-config-NAME.json")
    parser.add_argument("--activate", action="store_true",
                        help="with --profile: ALSO write swarm-config.json, making "
                             "this profile what the stack boots with")
    parser.add_argument("--list", action="store_true", dest="do_list",
                        help="list available roster profiles and exit")
    parser.add_argument("--set-default", metavar="NAME", default=None,
                        help="record NAME as the profile used when --profile is "
                             "omitted, then exit")
    parser.add_argument("--stock", action="store_true",
                        help="ignore the default profile and build from "
                             "ccc_config/agents/")
    parser.add_argument("--engine", metavar="ID", default=None,
                        choices=list(selectable_engines()),
                        help="select the stack-wide inference engine "
                             f"({'|'.join(selectable_engines())}); resolves to "
                             "that engine's roster profile and activates it")
    args = parser.parse_args(argv)
    root = args.root.resolve()

    if args.set_default:
        name = safe_profile(args.set_default)
        if not (root / ROSTERS_SUBDIR / name).is_dir():
            available = [n for n, _, _ in list_profiles(root)]
            log.error("no such profile %r; available: %s", name,
                      ", ".join(available) if available else "(none)")
            return 2
        blocked = mlx_unavailable_reason(profile_engine(root, name))
        if blocked:
            log.error("%s (profile %r)", blocked, name)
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
        active = root / "swarm-config.json"
        active_agents = None
        if active.is_file():
            try:
                active_agents = len(load_json(active).get("agents", []))
            except Exception:  # noqa: BLE001 — informational only, never fatal
                active_agents = None
        default = read_default_profile(root)
        log.info("roster profiles under %s:", ROSTERS_SUBDIR)
        log.info("  %-12s %-7s %-6s", "PROFILE", "ENGINE", "AGENTS")
        for name, count, engine in profiles:
            log.info("  %-12s %-7s %2d    %s", name, engine, count,
                     "<- default" if name == default else "")
        if default is None:
            log.info("  (no default set — bare invocations use ccc_config/agents/)")
        active_engine = profile_engine(root, default) if default else "-"
        log.info("stack engine: %s", active_engine)
        log.info("active swarm-config.json: %s",
                 f"{active_agents} agents" if active_agents is not None
                 else "absent or unreadable")
        return 0

    # Resolution order: explicit --profile, then --engine, then --stock, then the
    # recorded default, then the historical ccc_config/agents/ roster.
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

    if profile is not None:
        blocked = mlx_unavailable_reason(profile_engine(root, profile))
        if blocked:
            log.error("%s (profile %r)", blocked, profile)
            return 2

    config = build(root, profile)
    payload = json.dumps(config, indent=2, sort_keys=True) + "\n"
    n = len(config["agents"])

    if profile is None:
        emit(root, payload, "swarm-config.json")
        log.info("stock roster (ccc_config/agents/): %d agents", n)
        return 0

    emit(root, payload, f"swarm-config-{profile}.json")
    # A bare invocation that resolved through the default marker installs it —
    # that is what "default" has to mean, or the setting would do nothing.
    # --engine likewise: selecting the stack engine is an instruction, not a query.
    if args.activate or implicit_default or args.engine:
        activate(root, config, profile)
        # --engine makes the choice sticky, so the next bare launch keeps it.
        if args.engine:
            write_default_profile(root, profile)
        how = "default profile" if implicit_default else "profile"
        log.info("%s %r ACTIVE: %d agents on engine %s — restart the stack to apply",
                 how, profile, n, profile_engine(root, profile))
    else:
        log.info("profile %r built: %d agents (not active; pass --activate)", profile, n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
