"""SwarmFactory — loads per-agent JSON configs from config/agents/ at startup.

Validates each config against AgentConfig (Pydantic) and fails loudly on missing
required fields. See CLAUDE.md §2 (Fail Loudly).
"""
from __future__ import annotations

import glob
import logging
import os
from pathlib import Path
from typing import Any

from .model_dir import default_model_dir
from .stack_defaults import active_config

os.environ.setdefault("MATRIX_MODEL_DIR", default_model_dir())

from pydantic import BaseModel, Field, ValidationError, field_validator

from cari_store import AgentsRepo, SwarmConfigRepo

logger = logging.getLogger(__name__)

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_AGENTS_DIR = REPO_ROOT / "DATA/config" / "agents"


class AgentConfig(BaseModel):
    """Schema for a single agent file under config/agents/<slug>.json."""

    agent_id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    model: str = Field(min_length=1)
    system_prompt: str = Field(min_length=1)
    context: int = Field(gt=0)
    max_tokens: int = Field(gt=0)

    # Optional engine/transport fields preserved from legacy swarm-config.json.
    # backend wins over engine, as in configure: UI Launch writes backend and
    # keeps the agent file's engine, so a saved MLX agent reads engine "llama".
    backend: str | None = None
    engine: str | None = None
    server_group: str | None = None
    port: int | None = None
    gpu_layers: int | None = None
    temperature: float | None = Field(default=None, ge=0, le=2)
    n_batch: int | None = None
    read_timeout_secs: int | None = None
    max_concurrency: int | None = None

    # Routing barrier: "mlx" means this agent is owned by the Python MLX coordinator,
    # not the C++ coordinator. The C++ side skips these agents at configure time.
    coordinator: str | None = None

    # false = server-only: the proxy spawns its server, but no swarm mode
    # dispatches to it (external tools such as OpenHands call it directly).
    swarm: bool = True

    # Future fields (Phase 4): RAG config.
    rag: dict[str, Any] | None = None

    @field_validator("agent_id")
    @classmethod
    def _slug_only(cls, v: str) -> str:
        if any(c.isspace() for c in v):
            raise ValueError("agent_id must be slug-form (no whitespace)")
        return v

    @field_validator("model")
    @classmethod
    def _expand_model_path(cls, v: str) -> str:
        expanded = os.path.expandvars(os.path.expanduser(v))
        if "$" in expanded:
            # An unresolved ${VAR} would silently break llama-server at launch.
            logger.error("unresolved env var in model path: %s", v)
            raise ValueError(f"unresolved env var in model path: {v}")
        return expanded


class SwarmFactory:
    """Discovers and loads agent configurations into an in-memory registry."""

    def __init__(self, agents_dir: os.PathLike[str] | str = DEFAULT_AGENTS_DIR,
                 repo: AgentsRepo | None = None) -> None:
        self.agents_dir = Path(agents_dir)
        self.repo = repo or AgentsRepo(self.agents_dir)  # injected by tests
        self.active_swarm: dict[str, AgentConfig] = {}

    def load_swarm(self) -> dict[str, AgentConfig]:
        if not self.agents_dir.is_dir():
            logger.error("agents dir missing: %s", self.agents_dir)
            raise FileNotFoundError(self.agents_dir)

        pattern = str(self.agents_dir / "*.json")
        paths = sorted(glob.glob(pattern))
        if not paths:
            logger.error("no agent JSON files under %s", self.agents_dir)
            raise RuntimeError(f"no agents found in {self.agents_dir}")

        for path in paths:
            try:
                raw = self.repo.load(Path(path))  # inlines system_prompt_file
            except (OSError, ValueError) as exc:
                logger.error("failed to read agent config %s: %s", path, exc)
                raise

            try:
                cfg = AgentConfig.model_validate(raw)
            except ValidationError as exc:
                logger.error("invalid agent config %s: %s", path, exc)
                raise

            if cfg.agent_id in self.active_swarm:
                logger.error("duplicate agent_id %s in %s", cfg.agent_id, path)
                raise RuntimeError(f"duplicate agent_id: {cfg.agent_id}")

            self.active_swarm[cfg.agent_id] = cfg

        logger.info("[BOOT] loaded %d isolated agents from %s",
                    len(self.active_swarm), self.agents_dir)
        return self.active_swarm


# The roster the stack is actually SERVING. build_swarm_config.py --activate
# writes it and the proxy deploys it, so it reflects the selected profile;
# DATA/config/agents/ is only the stock roster and is wrong whenever any profile
# is active. With the vllm profile the two disagree on ports (8100 vs 8084-8088),
# so a sidecar reading the stock roster dials ports nothing is listening on.
DEPLOYED_CONFIG = SwarmConfigRepo.in_project(REPO_ROOT).path


def deployed_config_path() -> Path:
    """swarm-config.json under MATRIX_PROJECT_ROOT, else the repo's.

    An installed package (npm or tarball) has no swarm-config.json beside the
    code; cofiswarm-desktop stages it in ~/.matrix/run and exports that dir as
    MATRIX_PROJECT_ROOT (brewctl exports the repo root, so nothing changes there).
    """
    root = os.environ.get("MATRIX_PROJECT_ROOT", "").strip()
    return SwarmConfigRepo.in_project(Path(root)).path if root else DEPLOYED_CONFIG


def active_config_path() -> Path:
    """The config the proxy last deployed: what is actually running."""
    return Path(os.environ.get("MATRIX_ACTIVE_CONFIG") or active_config())


def load_roster_file(path: os.PathLike[str] | str,
                     store: SwarmConfigRepo | None = None) -> dict[str, AgentConfig]:
    """Read one monolithic config. Raises OSError or ValueError, never falls back.
    `store` is injected by tests; the default reads `path`."""
    agents = (store or SwarmConfigRepo(Path(path))).agents()
    if not isinstance(agents, list) or not agents:
        raise ValueError(f"{path} has no non-empty 'agents'")
    swarm: dict[str, AgentConfig] = {}
    for entry in agents:
        # The monolith strips agent_id (it is the per-agent loader's key), so
        # recover it from name, which build_swarm_config sorts by.
        merged = dict(entry)
        merged.setdefault("agent_id", merged.get("name", ""))
        # An agent added in the UI has no max_tokens. Same default as the coordinator
        # (coordinator_setup_wire.h), or one such agent makes the whole file unusable.
        merged.setdefault("max_tokens", 1024)
        cfg = AgentConfig.model_validate(merged)
        swarm[cfg.agent_id] = cfg
    return swarm


def load_deployed_swarm(
    config_path: os.PathLike[str] | str | None = None,
    agents_dir: os.PathLike[str] | str = DEFAULT_AGENTS_DIR,
) -> dict[str, AgentConfig]:
    """Load the deployed roster, falling back to the per-agent directory.

    Falls back rather than failing: swarm-config.json is a gitignored build
    artifact, so a fresh checkout that has not run build_swarm_config.py has
    only DATA/config/agents/ — which is exactly the case the old behaviour
    handled, and is still correct when no profile is active.
    """
    path = Path(config_path) if config_path is not None else deployed_config_path()
    if path.is_file():
        try:
            swarm = load_roster_file(path)
            logger.info("[BOOT] loaded %d deployed agents from %s", len(swarm), path)
            return swarm
        except (OSError, ValueError) as exc:  # ValidationError is a ValueError
            logger.error("unusable %s: %s — falling back to %s", path, exc, agents_dir)
    else:
        logger.info("%s absent — using stock roster %s", path, agents_dir)
    return SwarmFactory(agents_dir).load_swarm()
