"""Roster profiles and the stack-wide inference engine.

Each agent exists ONCE, in DATA/config/agents/<name>.json: who it is (name,
system_prompt, description, ...) plus its stock placement. A profile under
DATA/config/rosters/<name>/ holds a file only for agents it places differently,
and that file carries placement fields only (model, backend, port, context,
...). It REPLACES the agent's stock placement as a whole — nothing is mixed
field by field, so a stock `--device none` cannot leak into a vLLM profile.
roster_agents() is the one place that merge happens. Two facts drive profiles:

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
"""
from __future__ import annotations

import logging
import platform
import sys
from pathlib import Path

from cari_store import AgentsRepo

log = logging.getLogger("swarm_profiles")

ROSTERS_SUBDIR = Path("DATA/config") / "rosters"
STOCK_SUBDIR = Path("DATA/config") / "agents"

# Who an agent is. These live only in DATA/config/agents/; every other field is
# placement and may differ per profile.
IDENTITY_FIELDS = frozenset({
    "name", "agent_id", "description", "system_prompt", "system_prompt_file", "tags",
    "max_tokens", "read_timeout_secs",
})

# Names the profile used when --profile is omitted.
DEFAULT_MARKER = ROSTERS_SUBDIR / ".default"

# Engine ids the proxy understands. docker / docker-vllm exist in the C++ but
# are deployment wrappers rather than things a user picks as "the engine".
ENGINES = ("llama", "vllm", "mlx")


def mlx_unsupported_reason() -> str | None:
    """Why MLX cannot run on this host, or None where it can (Apple Silicon only).

    Mirrored in orchestration/lifecycle/_env.py for the RAG embedder; kept as
    two copies because tests import this module without COMPUTE on the path.
    """
    if sys.platform == "darwin" and platform.machine() == "arm64":
        return None
    return (f"MLX runs only on Apple Silicon macOS; this host is "
            f"{platform.system()}/{platform.machine()}. Use the llama or vllm engine.")

MIXED = "mixed"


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


def roster_agents(root: Path, name: str | None = None) -> list[tuple[Path, dict]]:
    """(source file, agent dict) for every agent in the stock roster or in
    profile NAME. Raises ValueError for a malformed profile, OSError /
    json.JSONDecodeError for an unreadable file. A stock agent's
    system_prompt_file is inlined as system_prompt (cari_store.AgentsRepo)."""
    repo = AgentsRepo(root / STOCK_SUBDIR)
    stock = sorted((root / STOCK_SUBDIR).glob("*.json"))
    if name is None:
        return [(p, repo.load(p)) for p in stock]
    pdir = profile_dir(root, name)
    stray = sorted(p.name for p in pdir.glob("*.json") if not (root / STOCK_SUBDIR / p.name).is_file())
    if stray:
        raise ValueError(f"profile {name!r} places agents that are not in {STOCK_SUBDIR}: {', '.join(stray)}")
    out = []
    for path in stock:
        base = repo.load(path)
        override = pdir / path.name
        if not override.is_file():
            out.append((path, base))
            continue
        placement = repo.read_raw(override)
        restated = sorted(IDENTITY_FIELDS & placement.keys())
        if restated:
            raise ValueError(f"{override}: identity fields {restated} belong only in {STOCK_SUBDIR}/{path.name}")
        merged = {k: v for k, v in base.items() if k in IDENTITY_FIELDS}
        merged.update(placement)
        out.append((override, merged))
    return out


def profile_engine(root: Path, name: str) -> str:
    """The engine a profile runs on: a single id, or MIXED when it disagrees
    with itself. Read from the agents rather than stored separately — a stored
    label can drift from the roster it claims to describe."""
    try:
        agents = roster_agents(root, name)
    except (OSError, ValueError) as exc:  # JSONDecodeError is a ValueError
        log.error("profile %r: %s", name, exc)
        return MIXED
    found = {a.get("backend") or a.get("engine") or "llama" for _, a in agents}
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
            out.append((d.name, len(list((root / STOCK_SUBDIR).glob("*.json"))), profile_engine(root, d.name)))
    return out


def _read_marker(root: Path, marker: Path) -> str | None:
    path = root / marker
    if not path.is_file():
        return None
    name = path.read_text().strip()
    if not name:
        return None
    if not profile_dir(root, name).is_dir():
        # The profile was deleted (or renamed) since this box recorded it. The
        # marker is per-machine state this module wrote, so retire it rather
        # than fail or re-warn on every launch: callers then take their
        # no-default path, which is the machine-neutral stock roster.
        try:
            path.unlink()
        except OSError as exc:
            log.error("%s names profile %r, which no longer exists, and could not be "
                      "removed (%s) — delete it by hand", marker, name, exc)
            return None
        log.warning("%s named profile %r, which no longer exists — removed the marker; "
                    "using the stock roster (DATA/config/agents/)", marker, name)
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
    if engine not in ENGINES:
        return None, f"unknown engine {engine!r} (known: {', '.join(ENGINES)})"
    if engine == "mlx" and mlx_unsupported_reason():
        return None, mlx_unsupported_reason()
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
