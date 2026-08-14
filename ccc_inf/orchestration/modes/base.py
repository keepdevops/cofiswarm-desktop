"""OrchestrationMode ABC — every execution mode (flat, pipeline, ToT, ...) implements this.

A mode receives a ModeContext (the active swarm + backends) and a query, and
yields Events that the coordinator streams back to the client.

"""
from __future__ import annotations

import logging
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Mapping

from backends.base import InferenceBackend
from orchestration.manager import AgentConfig

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Event:
    """One unit emitted by a mode (token chunk, agent boundary, final result)."""

    kind: str  # "token" | "agent_start" | "agent_end" | "result" | "error"
    agent_id: str | None = None
    text: str = ""
    meta: Mapping[str, Any] | None = None


@dataclass
class ModeContext:
    """Everything a mode needs to execute one query."""

    swarm: Mapping[str, AgentConfig]
    backends: Mapping[str, InferenceBackend]
    agents: list[str] = field(default_factory=list)  # subset of swarm participating
    params: dict[str, Any] = field(default_factory=dict)  # mode-specific knobs
    request_id: str = ""
    # Optional RAG plumbing. When both are set and an agent has rag.enabled
    # in its config, modes inject retrieved top-k chunks into the prompt.
    embedder: Any = None
    store: Any = None

    def agent(self, agent_id: str) -> AgentConfig:
        try:
            return self.swarm[agent_id]
        except KeyError as exc:
            logger.error("agent %s not in swarm (have %s)", agent_id, list(self.swarm))
            raise

    def backend_for(self, agent_id: str) -> InferenceBackend:
        """Resolve this agent's backend, preferring a per-agent entry.

        agent_id is tried FIRST because `engine` is not an identity: every agent
        in a llama roster has engine == "llama", so keying on it collapsed all 13
        onto whichever backend was built last — every mode then talked to that
        one port, ignoring each agent's own model. server_group is a real
        grouping (one server per group) and stays as the fallback for callers
        that still build backends that way.
        """
        cfg = self.agent(agent_id)
        for target in (agent_id, cfg.server_group, cfg.engine):
            if target and target in self.backends:
                return self.backends[target]
        logger.error("no backend for %s (tried %r/%r/%r, have %s)",
                     agent_id, agent_id, cfg.server_group, cfg.engine,
                     list(self.backends))
        raise KeyError(f"no backend for agent {agent_id}")


class OrchestrationMode(ABC):
    """Subclass and set `mode_id` (matches filename slug)."""

    mode_id: str = ""

    @abstractmethod
    async def execute(self, ctx: ModeContext, query: str) -> AsyncIterator[Event]:
        """Yield Events. Implementations must yield at least one final `result` event."""
