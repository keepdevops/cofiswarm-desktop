"""Roster profiles and the stack-wide inference engine.

A profile is an agent roster under ccc_config/rosters/<name>/, same per-agent
JSON schema as ccc_config/agents/. Two facts drive this module:

  * One GPU cannot host every model at once, so which models are resident is a
    deployment choice.
  * The engines cannot share a GPU either. vLLM claims its
    --gpu-memory-utilization slice of TOTAL VRAM up front and llama.cpp offloads
    into whatever is left, so on a single card the engine is a property of the
    WHOLE STACK, not of an individual agent. That is why engine selection is
    modelled here, at the profile layer, rather than per agent.

Engine ids are the strings the C++ proxy dispatches on
(proxy_configure_spawn.cpp): llama | mlx | vllm. Note "llama", never
"llamacpp" — the proxy's fallthrough makes a wrong id appear to work while
every explicit `backend == "llama"` test (health probe, KV pressure, spawn
stagger) silently misses it.

MLX is Apple Silicon only. Linux install and launch never offer it: Metal
wheels do not install, and `--engine mlx` would come up on a roster that
cannot start. selectable_engines() is what argparse / help text use.
"""
from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

log = logging.getLogger("swarm_profiles")

ROSTERS_SUBDIR = Path("ccc_config") / "rosters"

# Names the profile used when --profile is omitted.
DEFAULT_MARKER = ROSTERS_SUBDIR / ".default"

# Engine ids the proxy understands. docker / docker-vllm exist in the C++ but
# are deployment wrappers rather than things a user picks as "the engine".
ENGINES = ("llama", "vllm", "mlx")

MIXED = "mixed"


def mlx_available() -> bool:
    """MLX inference exists only on Darwin. Linux has no Metal, no mlx-lm."""
    return sys.platform == "darwin"


def selectable_engines() -> tuple[str, ...]:
    """Engines a user may pass to --engine on this host."""
    if mlx_available():
        return ENGINES
    return ("llama", "vllm")


def mlx_unavailable_reason(engine: str) -> str | None:
    """Why ENGINE cannot be selected here, or None if it can."""
    if engine == "mlx" and not mlx_available():
        return "mlx is Apple Silicon only — not an option on Linux"
    return None


def engine_marker(engine: str) -> Path:
    """Per-engine default, so `--engine llama` has a defined answer even when
    several llama profiles exist."""
    return ROSTERS_SUBDIR / f".default-{engine}"


def safe_profile(name: str) -> str | None:
    """Reject anything that could escape the rosters directory. Returns None
    (caller decides how to fail) rather than exiting, so this stays importable."""
    if not name or name in {".", ".."}:
        return None
    if any(c in name for c in "/\\\0"):
        return None
    return name


def profile_dir(root: Path, name: str) -> Path:
    return root / ROSTERS_SUBDIR / name


def profile_engine(root: Path, name: str) -> str:
    """The engine a profile runs on: a single id, or MIXED when it disagrees
    with itself. Read from the agents rather than stored separately — a stored
    label can drift from the roster it claims to describe."""
    found = set()
    for path in sorted(profile_dir(root, name).glob("*.json")):
        try:
            agent = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError) as exc:
            log.error("unreadable agent file %s: %s", path, exc)
            return MIXED
        found.add(agent.get("backend") or agent.get("engine") or "llama")
    if not found:
        return MIXED
    if len(found) == 1:
        return next(iter(found))
    return MIXED


def list_profiles(root: Path) -> list[tuple[str, int, str]]:
    """(name, agent_count, engine) for every profile, sorted by name."""
    rosters = root / ROSTERS_SUBDIR
    if not rosters.is_dir():
        return []
    out = []
    for d in sorted(rosters.iterdir()):
        if d.is_dir():
            out.append((d.name, len(list(d.glob("*.json"))), profile_engine(root, d.name)))
    return out


def _read_marker(root: Path, marker: Path) -> str | None:
    path = root / marker
    if not path.is_file():
        return None
    name = path.read_text().strip()
    if not name:
        return None
    if not profile_dir(root, name).is_dir():
        log.error("%s names profile %r, which has no roster directory", marker, name)
        return None
    return name


def read_default_profile(root: Path) -> str | None:
    return _read_marker(root, DEFAULT_MARKER)


def write_default_profile(root: Path, name: str) -> str:
    """Record NAME as the global default AND as the default for its engine, so
    a later `--engine <that engine>` returns to the same roster."""
    (root / ROSTERS_SUBDIR).mkdir(parents=True, exist_ok=True)
    (root / DEFAULT_MARKER).write_text(name + "\n")
    engine = profile_engine(root, name)
    if engine in ENGINES:
        (root / engine_marker(engine)).write_text(name + "\n")
    return engine


def resolve_engine(root: Path, engine: str) -> tuple[str | None, str]:
    """Profile to use for ENGINE, as (name, why).

    Order: the recorded per-engine default, then the sole profile using that
    engine. Ambiguity is an error rather than a guess — picking one of several
    rosters silently would change which models load.
    """
    blocked = mlx_unavailable_reason(engine)
    if blocked:
        return None, blocked
    if engine not in ENGINES:
        return None, f"unknown engine {engine!r} (known: {', '.join(selectable_engines())})"
    if engine not in selectable_engines():
        return None, f"engine {engine!r} is not available on this host"
    recorded = _read_marker(root, engine_marker(engine))
    if recorded:
        return recorded, f"recorded default for {engine}"
    candidates = [n for n, _, e in list_profiles(root) if e == engine]
    if not candidates:
        return None, f"no roster profile uses the {engine} engine"
    if len(candidates) > 1:
        return None, (f"{len(candidates)} profiles use {engine} "
                      f"({', '.join(candidates)}) — pick one with --profile, "
                      f"or set the default with --set-default")
    return candidates[0], f"only {engine} profile"
