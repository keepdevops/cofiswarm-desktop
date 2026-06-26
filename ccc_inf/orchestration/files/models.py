"""Pydantic request/response schemas for the session file workspace sidecar.

Every operation the CodeMirror editor performs on disk crosses this boundary,
so this module is the single validation gate (CLAUDE.md §2): a request that
does not parse here never reaches the filesystem. The path validator is
defence-in-depth — it rejects the obvious traversal shapes loudly, while the
real confinement happens in `SessionWorkspace._resolve` (session.py).

House style mirrors orchestration/manager.py: Pydantic v2, `Field` constraints,
`str | None`, `@field_validator` that logs before raising.
"""
from __future__ import annotations

import logging

from pydantic import BaseModel, Field, field_validator

logger = logging.getLogger(__name__)

# Relative paths only. An absolute path, a parent-dir hop, or a NUL byte are all
# attempts (deliberate or accidental) to escape the per-session workspace root.
_FORBIDDEN_SEGMENTS = {"..", ""}


def _validate_rel_path(value: str, *, field: str) -> str:
    """Reject anything that isn't a clean workspace-relative path.

    Allows nested paths like ``src/main.py`` but refuses absolute paths,
    ``..`` hops, backslashes, and NUL bytes. An empty string means "the
    workspace root itself", which is valid for listing but not for the
    file-targeting fields — callers gate that separately.
    """
    if "\x00" in value:
        logger.error("file request: NUL byte in %s", field)
        raise ValueError(f"{field} contains a NUL byte")
    if value.startswith("/") or value.startswith("~"):
        logger.error("file request: absolute path rejected for %s: %r", field, value)
        raise ValueError(f"{field} must be workspace-relative, not absolute")
    if "\\" in value:
        logger.error("file request: backslash rejected for %s: %r", field, value)
        raise ValueError(f"{field} must use forward slashes")
    parts = [p for p in value.split("/") if p not in (".",)]
    if any(p == ".." for p in parts):
        logger.error("file request: parent-dir hop rejected for %s: %r", field, value)
        raise ValueError(f"{field} must not contain '..'")
    return value.strip("/")


class _SessionRequest(BaseModel):
    """Base for every file op — carries the session that scopes the workspace."""

    session_id: str = Field(min_length=1, max_length=200)

    @field_validator("session_id")
    @classmethod
    def _no_whitespace(cls, v: str) -> str:
        if any(c.isspace() for c in v):
            logger.error("file request: session_id has whitespace: %r", v)
            raise ValueError("session_id must not contain whitespace")
        return v


class ListDirRequest(_SessionRequest):
    # Empty path == the workspace root.
    path: str = Field(default="")

    @field_validator("path")
    @classmethod
    def _check(cls, v: str) -> str:
        return _validate_rel_path(v, field="path")


class ReadFileRequest(_SessionRequest):
    path: str = Field(min_length=1)

    @field_validator("path")
    @classmethod
    def _check(cls, v: str) -> str:
        rel = _validate_rel_path(v, field="path")
        if not rel:
            raise ValueError("path must name a file")
        return rel


class WriteFileRequest(_SessionRequest):
    path: str = Field(min_length=1)
    content: str = ""

    @field_validator("path")
    @classmethod
    def _check(cls, v: str) -> str:
        rel = _validate_rel_path(v, field="path")
        if not rel:
            raise ValueError("path must name a file")
        return rel


class CopyRequest(_SessionRequest):
    src: str = Field(min_length=1)
    dst: str = Field(min_length=1)

    @field_validator("src", "dst")
    @classmethod
    def _check(cls, v: str, info) -> str:
        rel = _validate_rel_path(v, field=info.field_name)
        if not rel:
            raise ValueError(f"{info.field_name} must name a file or directory")
        return rel


# --- Response models ---------------------------------------------------------

class DirEntry(BaseModel):
    name: str
    is_dir: bool
    size: int = 0


class ListDirResponse(BaseModel):
    path: str
    entries: list[DirEntry]


class FileContent(BaseModel):
    path: str
    content: str
    language: str


class WriteResult(BaseModel):
    path: str
    bytes: int


class CopyResult(BaseModel):
    src: str
    dst: str
    is_dir: bool
