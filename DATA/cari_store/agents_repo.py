"""Repository for per-agent definitions: ``DATA/config/agents/<name>.json``.

An agent file may keep its system prompt in a Markdown file beside it:

    "system_prompt_file": "architect.md"

The file holds the prompt verbatim (one trailing newline is not part of the
prompt). ``load`` returns the agent with ``system_prompt`` filled in and
``system_prompt_file`` removed, so every consumer (``swarm-config.json``, the
coordinator, the sidecar) sees exactly the inline shape it always has.
An inline ``system_prompt`` still works; naming both is an error.

Errors: missing file → FileNotFoundError, bad JSON, bad reference or schema →
ValueError, filesystem failure → OSError. Each is logged where it is raised.
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, ValidationError

logger = logging.getLogger(__name__)

RELATIVE = Path("DATA/config") / "agents"
PROMPT_KEY = "system_prompt"
PROMPT_FILE_KEY = "system_prompt_file"


class AgentFile(BaseModel):
    """Shape of one agent file. Only ``name`` is required; the rest passes through."""
    model_config = ConfigDict(extra="allow")
    name: str
    system_prompt: str | None = None
    system_prompt_file: str | None = None


class AgentsRepo:
    """Read agent definitions (and their prompt files) from one directory."""

    def __init__(self, directory: Path) -> None:
        self.dir = Path(directory)

    @classmethod
    def in_project(cls, project_root: Path) -> "AgentsRepo":
        """The agents directory of a project (``DATA/config/agents``)."""
        return cls(Path(project_root) / RELATIVE)

    def paths(self) -> list[Path]:
        """Every ``*.json`` agent file, sorted by filename."""
        if not self.dir.is_dir():
            logger.error("agents directory missing: %s", self.dir)
            raise FileNotFoundError(f"agents directory missing: {self.dir}")
        return sorted(self.dir.glob("*.json"))

    def read_raw(self, path: Path) -> dict[str, Any]:
        """The agent file as written: ``system_prompt_file`` not resolved."""
        try:
            raw = Path(path).read_text(encoding="utf-8")
        except OSError as exc:
            logger.error("cannot read agent file %s: %s", path, exc)
            raise
        try:
            doc = json.loads(raw)
        except json.JSONDecodeError as exc:
            logger.error("bad JSON in %s: %s", path, exc)
            raise ValueError(f"bad JSON in {path}") from exc
        if not isinstance(doc, dict):
            logger.error("%s is not a JSON object", path)
            raise ValueError(f"{path} is not a JSON object")
        return doc

    def prompt_path(self, path: Path, ref: Any) -> Path:
        """The Markdown file ``ref`` names: a plain ``*.md`` filename beside ``path``."""
        if not isinstance(ref, str) or not ref.endswith(".md") or ref in (".md",) \
                or any(c in ref for c in "/\\\0") or ref.startswith("."):
            logger.error("%s: %s must be a plain *.md filename, got %r", path, PROMPT_FILE_KEY, ref)
            raise ValueError(f"{path}: bad {PROMPT_FILE_KEY} {ref!r}")
        return Path(path).parent / ref

    def resolve(self, path: Path, doc: dict[str, Any]) -> dict[str, Any]:
        """Validate ``doc`` and inline its prompt file. Returns a new dict."""
        if "name" not in doc:  # the commonest mistake gets the plain message
            logger.error("%s missing 'name' field", path)
            raise ValueError(f"{path} missing 'name' field")
        try:
            AgentFile.model_validate(doc)
        except ValidationError as exc:
            logger.error("%s fails the agent schema: %s", path, exc)
            raise ValueError(f"{path} fails the agent schema") from exc
        if PROMPT_FILE_KEY not in doc:
            return dict(doc)
        if PROMPT_KEY in doc:
            logger.error("%s sets both %s and %s", path, PROMPT_KEY, PROMPT_FILE_KEY)
            raise ValueError(f"{path} sets both {PROMPT_KEY} and {PROMPT_FILE_KEY}")
        md = self.prompt_path(path, doc[PROMPT_FILE_KEY])
        try:
            # newline="": bytes as stored, exactly what the C++ loader sees.
            with open(md, encoding="utf-8", newline="") as handle:
                text = handle.read()
        except FileNotFoundError:
            logger.error("%s: prompt file %s does not exist", path, md)
            raise
        except OSError as exc:
            logger.error("%s: cannot read prompt file %s: %s", path, md, exc)
            raise
        out = {k: v for k, v in doc.items() if k != PROMPT_FILE_KEY}
        out[PROMPT_KEY] = text[:-1] if text.endswith("\n") else text
        return out

    def load(self, path: Path) -> dict[str, Any]:
        """One agent, prompt inlined."""
        return self.resolve(path, self.read_raw(path))

    def load_all(self) -> list[tuple[Path, dict[str, Any]]]:
        """(file, agent) for every agent in the directory, prompts inlined."""
        return [(p, self.load(p)) for p in self.paths()]

    # ── writes (used by the one-off migration and by tests) ───────────────
    def write_prompt(self, md_path: Path, prompt: str) -> None:
        """Write a prompt file atomically: the prompt plus one trailing newline."""
        md_path = Path(md_path)
        try:
            mode = md_path.stat().st_mode & 0o777
        except FileNotFoundError:
            mode = 0o644
        fd, tmp = tempfile.mkstemp(dir=md_path.parent, prefix=f".{md_path.name}.")
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
                handle.write(prompt + "\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(tmp, mode)
            os.replace(tmp, md_path)
        except OSError as exc:
            logger.error("atomic write of %s failed: %s", md_path, exc)
            try:
                os.unlink(tmp)
            except OSError as cleanup:
                logger.error("cannot remove temp file %s: %s", tmp, cleanup)
            raise
