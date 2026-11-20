"""Discover benchmark targets from the running stack's active config.

Agents map many-to-one onto serving processes: several agents share a
`server_group` and therefore a port and a loaded model. Benchmarking per agent
would measure the same llama-server four times and report it as four results,
so everything here collapses to the SERVER GROUP — one target per (port, model).

Nothing in this module resolves a model by name or reaches a registry. `model`
is read verbatim out of the config as a local filesystem path and used only as a
label, so target discovery stays air-gapped.
"""
from __future__ import annotations

import json
import logging
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path

logger = logging.getLogger(__name__)

# Backend ids as accepted by /api/configure. `llamacpp` is deliberately absent —
# it is the legacy misspelling the UI once shipped, and treating it as valid here
# would reintroduce the silent-fallthrough class of bug the C++ side now rejects.
LLAMA_BACKENDS = {"llama", "docker"}
VLLM_BACKENDS = {"vllm", "docker-vllm"}
DEFAULT_BACKEND = "llama"
REPO = Path(__file__).resolve().parents[2]  # bench/ is <repo>/ccc_scripts/bench/
HOST_PLATFORM = sys.platform  # decides whether a CPU pin holds (cpu_pinned)

# Benchmark target names as the CLI exposes them, mapped to (backend, placement).
# `llama-gpu` and `llama-cpu` are not separate engines — same llama-server binary,
# same protocol — they are the same engine split by where its server group runs.
# The split earns its own name because the two are not comparable: a CPU group is
# ~25x slower, so it needs its own workload sizing and its own row in a report
# rather than being averaged into a GPU number or silently dropped.
TARGET_SPECS: dict[str, tuple[str, str | None]] = {
    "llama":     ("llama", None),
    "llama-gpu": ("llama", "gpu"),
    "llama-cpu": ("llama", "cpu"),
    "vllm":      ("vllm", None),
}


def cpu_pinned(extra_args, backend: str = DEFAULT_BACKEND) -> bool:
    """Whether `--device none` (or `-dev none`) really runs this agent on CPU.

    Mirrors the proxy (proxy_cpu_pin.h, proxy_memory_budget_apply.cpp): on macOS
    its memory budget lifts the pin from llama groups at spawn, because unified
    memory means it frees nothing and only runs slower. The configs keep the
    flag, so it has to be decided here. Linux keeps the pin, where it guards
    VRAM, and MATRIX_MEMORY_BUDGET=off|0 keeps it everywhere.
    """
    args = list(extra_args or [])
    if not any(a in ("--device", "-dev") and b == "none" for a, b in zip(args, args[1:])):
        return False
    lifted = (HOST_PLATFORM == "darwin" and backend == "llama"
              and os.environ.get("MATRIX_MEMORY_BUDGET", "") not in ("off", "0"))
    return not lifted


@dataclass
class Target:
    """One serving process: a port, the model it loaded, the agents it serves."""
    engine: str
    port: int
    model: str
    server_group: str
    agents: list[str] = field(default_factory=list)
    context: int | None = None
    parallel: int | None = None
    cpu_pinned: bool = False

    @property
    def label(self) -> str:
        return f"{self.server_group}:{self.port}"

    @property
    def model_name(self) -> str:
        return Path(self.model).name if self.model else "(unknown)"


def config_path(explicit: str | None = None) -> Path:
    """The config to read: --config, then MATRIX_SWARM_CONFIG, then the active config.

    The active config is what the proxy wrote for the running stack, and the only
    copy with each agent's engine port: the source swarm-config.json has none,
    since ports are assigned at configure. Its path is MATRIX_ACTIVE_CONFIG, else
    `activeConfig` in DATA/config/stack-defaults.json, as the stack resolves it.
    """
    for value in (explicit, os.environ.get("MATRIX_SWARM_CONFIG"), os.environ.get("MATRIX_ACTIVE_CONFIG")):
        if value:
            return Path(value).expanduser()
    defaults = REPO / "DATA" / "config" / "stack-defaults.json"
    try:
        return Path(json.loads(defaults.read_text(encoding="utf-8"))["activeConfig"])
    except (OSError, ValueError, KeyError) as exc:
        logger.error("cannot read activeConfig from %s: %s", defaults, exc)
        raise ValueError(f"no active config path in {defaults}; pass --config") from exc


def load_agents(path: Path) -> list[dict]:
    if not path.is_file():
        raise FileNotFoundError(
            f"no config at {path}. Start the stack (brewctl up) so the proxy "
            "writes the active config, or pass --config / set MATRIX_SWARM_CONFIG."
        )
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"{path} is not valid JSON: {exc}") from exc
    agents = data.get("agents")
    if not isinstance(agents, list) or not agents:
        raise ValueError(f"{path} has no non-empty 'agents' array")
    return agents


def backend_of(agent: dict) -> str:
    """Resolve an agent's backend id, mirroring the C++ resolution order.

    A missing backend defaults to `llama`, matching DEFAULT_BACKEND on the C++
    side. A present-but-non-string value is an error rather than a fallback:
    the coordinator rejects it with HTTP 400, so a benchmark that silently
    treated it as llama would be measuring a roster that cannot actually start.
    """
    for key in ("backend", "engine"):
        if key not in agent:
            continue
        value = agent[key]
        if not isinstance(value, str):
            raise ValueError(
                f"agent {agent.get('name')!r} has non-string {key}: {value!r} — "
                "the coordinator rejects this with HTTP 400"
            )
        if value:
            return value
    return DEFAULT_BACKEND


def discover(engine: str, path: Path, placement: str | None = None) -> list[Target]:
    """Collapse the roster to one Target per server group for `engine`.

    `placement` filters to "gpu" or "cpu" groups; None keeps both. Accepts either
    a bare backend ("llama") or a CLI target name ("llama-cpu"), in which case the
    name's own placement wins.
    """
    if engine in TARGET_SPECS:
        engine, spec_placement = TARGET_SPECS[engine]
        placement = placement or spec_placement
    wanted = LLAMA_BACKENDS if engine == "llama" else VLLM_BACKENDS
    by_group: dict[tuple, Target] = {}

    for agent in load_agents(path):
        backend = backend_of(agent)
        if backend not in wanted:
            continue
        port = agent.get("port")
        if not isinstance(port, int):
            logger.warning("skipping agent %r: no integer port (%r)",
                           agent.get("name"), port)
            continue
        group = agent.get("server_group") or f"port{port}"
        key = (group, port)
        if key not in by_group:
            by_group[key] = Target(
                engine=engine,
                port=port,
                model=agent.get("model") or "",
                server_group=group,
                context=agent.get("context"),
                parallel=agent.get("parallel"),
            )
        # extra_args merge per server group, so one pinned agent pins the whole
        # group. Worth carrying into the report: a 5 tok/s row is a deliberate
        # config choice, not a regression, and mixing it into a GPU average would
        # be wrong.
        by_group[key].cpu_pinned |= cpu_pinned(agent.get("extra_args"), backend)
        by_group[key].agents.append(agent.get("name") or "?")

    targets = sorted(by_group.values(), key=lambda t: t.port)
    if not targets:
        raise ValueError(
            f"no {engine} targets in {path}. Backends present: "
            f"{sorted({backend_of(a) for a in load_agents(path)})}"
        )

    if placement in ("gpu", "cpu"):
        want_cpu = placement == "cpu"
        kept = [t for t in targets if t.cpu_pinned == want_cpu]
        if not kept:
            other = "GPU" if want_cpu else "CPU-pinned"
            raise ValueError(
                f"no {placement.upper()} {engine} groups in {path} — every group "
                f"found is {other}: "
                + ", ".join(f"{t.label} ({t.model_name})" for t in targets)
            )
        targets = kept
    return targets
