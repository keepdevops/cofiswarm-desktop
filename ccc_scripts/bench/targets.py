"""Discover benchmark targets from the live `swarm-config.json`.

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
from dataclasses import dataclass, field
from pathlib import Path

logger = logging.getLogger(__name__)

# Backend ids as accepted by /api/configure. `llamacpp` is deliberately absent —
# it is the legacy misspelling the UI once shipped, and treating it as valid here
# would reintroduce the silent-fallthrough class of bug the C++ side now rejects.
LLAMA_BACKENDS = {"llama", "docker"}
VLLM_BACKENDS = {"vllm", "docker-vllm"}
DEFAULT_BACKEND = "llama"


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
    """Locate swarm-config.json: explicit flag, then env, then the repo root."""
    if explicit:
        return Path(explicit).expanduser()
    env = os.environ.get("MATRIX_SWARM_CONFIG")
    if env:
        return Path(env).expanduser()
    # bench/ lives at <repo>/ccc_scripts/bench/, so the repo root is two up.
    return Path(__file__).resolve().parents[2] / "swarm-config.json"


def load_agents(path: Path) -> list[dict]:
    if not path.is_file():
        raise FileNotFoundError(
            f"swarm-config.json not found at {path}. Pass --config, set "
            "MATRIX_SWARM_CONFIG, or run from the repo."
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


def discover(engine: str, path: Path) -> list[Target]:
    """Collapse the roster to one Target per server group for `engine`."""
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
            extra = agent.get("extra_args") or []
            by_group[key] = Target(
                engine=engine,
                port=port,
                model=agent.get("model") or "",
                server_group=group,
                context=agent.get("context"),
                parallel=agent.get("parallel"),
                # `--device none` pins the group to CPU. Worth carrying into the
                # report: a 5 tok/s row is a deliberate config choice here, not a
                # regression, and mixing it into a GPU average would be wrong.
                cpu_pinned=("--device" in extra
                            and "none" in extra[extra.index("--device") + 1:
                                                extra.index("--device") + 2]),
            )
        by_group[key].agents.append(agent.get("name") or "?")

    targets = sorted(by_group.values(), key=lambda t: t.port)
    if not targets:
        raise ValueError(
            f"no {engine} targets in {path}. Backends present: "
            f"{sorted({backend_of(a) for a in load_agents(path)})}"
        )
    return targets
