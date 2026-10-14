"""SessionWorkspace — the concrete, sandboxed "Session" the editor reads/writes.

Each session_id owns one directory tree under MATRIX_SESSIONS_DIR; every
filesystem op is confined to it by `_resolve`, which re-checks containment
*after* symlink/`..` resolution so a crafted path can never escape the root.

This is the only place that touches the disk. Inputs are already Pydantic-
validated (models.py), but `_resolve` is the load-bearing guard — never bypass
it. CLAUDE.md §2: every failure path logs and raises; nothing fails silently.
"""
from __future__ import annotations

import logging
import os
import shutil
from pathlib import Path

from pydantic import BaseModel, Field, PrivateAttr, field_validator

from .models import CopyResult, DirEntry, FileContent, ListDirResponse, WriteResult

logger = logging.getLogger(__name__)

# Extension → CodeMirror language key (matches SwarmEditor.js langMap). Anything
# unmapped falls back to "text", which the editor renders without a grammar.
_EXT_LANG = {
    ".py": "python", ".js": "javascript", ".jsx": "javascript",
    ".ts": "javascript", ".tsx": "javascript", ".mjs": "javascript",
    ".cpp": "cpp", ".cc": "cpp", ".cxx": "cpp", ".h": "cpp", ".hpp": "cpp",
    ".c": "cpp", ".rs": "rust", ".go": "go", ".java": "java",
    ".json": "json", ".html": "html", ".htm": "html", ".css": "css",
    ".sql": "sql", ".php": "php", ".md": "markdown", ".markdown": "markdown",
    ".xml": "xml",
}

# Refuse to slurp anything larger than this into the editor (and to accept it on
# write). Matches the RAG sidecar's spirit: a loud guard, not a real workflow cap.
MAX_FILE_BYTES = int(os.environ.get("FILES_MAX_BYTES", 8 * 1024 * 1024))


def _workspace_root() -> Path:
    # ~/.matrix is this product's per-user state dir (run/, slots/ live there
    # too). The old default, ~/.cofiswarm/sessions, sat inside another product's
    # state dir under a COFISWARM_* name.
    base = os.environ.get("MATRIX_SESSIONS_DIR", "").strip()
    root = Path(base).expanduser() if base else Path.home() / ".matrix" / "sessions"
    return root


def _safe_id(session_id: str) -> str:
    """Filesystem-safe single path segment for a session id (no traversal)."""
    cleaned = "".join(c if (c.isalnum() or c in "._-") else "_" for c in session_id)[:120]
    if not cleaned or cleaned in (".", ".."):
        logger.error("workspace: session_id sanitizes to unusable %r", session_id)
        raise ValueError("session_id is empty after sanitizing")
    return cleaned


def infer_language(path: Path) -> str:
    return _EXT_LANG.get(path.suffix.lower(), "text")


class SessionWorkspace(BaseModel):
    """Per-session sandbox rooted at <sessions_dir>/<session_id>/workspace/."""

    session_id: str = Field(min_length=1)
    _root: Path = PrivateAttr()

    @field_validator("session_id")
    @classmethod
    def _validate(cls, v: str) -> str:
        _safe_id(v)  # raises loudly if unusable
        return v

    def model_post_init(self, _ctx) -> None:
        self._root = _workspace_root() / _safe_id(self.session_id) / "workspace"
        self._root.mkdir(parents=True, exist_ok=True)

    @property
    def root(self) -> Path:
        return self._root

    def _resolve(self, rel: str) -> Path:
        """Join `rel` onto the root and prove the result stays inside it.

        `resolve()` collapses symlinks and `..`, so the containment check below
        is the real boundary — the Pydantic validator is only a first cut.
        """
        target = (self._root / rel).resolve()
        root = self._root.resolve()
        if target != root and root not in target.parents:
            logger.error("workspace escape blocked: rel=%r resolved=%s root=%s",
                         rel, target, root)
            raise ValueError("path escapes the session workspace")
        return target

    def list_dir(self, rel: str) -> ListDirResponse:
        target = self._resolve(rel)
        if not target.exists():
            logger.error("list_dir: %s does not exist", target)
            raise FileNotFoundError(f"no such directory: {rel or '.'}")
        if not target.is_dir():
            raise NotADirectoryError(f"not a directory: {rel}")
        entries: list[DirEntry] = []
        for child in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            is_dir = child.is_dir()
            entries.append(DirEntry(
                name=child.name,
                is_dir=is_dir,
                size=0 if is_dir else child.stat().st_size,
            ))
        return ListDirResponse(path=rel, entries=entries)

    def read_file(self, rel: str) -> FileContent:
        target = self._resolve(rel)
        if not target.is_file():
            logger.error("read_file: %s is not a file", target)
            raise FileNotFoundError(f"no such file: {rel}")
        size = target.stat().st_size
        if size > MAX_FILE_BYTES:
            logger.error("read_file: %s is %d bytes (> %d)", target, size, MAX_FILE_BYTES)
            raise ValueError(f"file too large: {size} bytes")
        text = target.read_text(encoding="utf-8")
        return FileContent(path=rel, content=text, language=infer_language(target))

    def write_file(self, rel: str, content: str) -> WriteResult:
        data = content.encode("utf-8")
        if len(data) > MAX_FILE_BYTES:
            logger.error("write_file: %s payload %d bytes (> %d)", rel, len(data), MAX_FILE_BYTES)
            raise ValueError(f"content too large: {len(data)} bytes")
        target = self._resolve(rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        return WriteResult(path=rel, bytes=len(data))

    def copy(self, src: str, dst: str) -> CopyResult:
        src_path = self._resolve(src)
        dst_path = self._resolve(dst)
        if not src_path.exists():
            logger.error("copy: source %s does not exist", src_path)
            raise FileNotFoundError(f"no such source: {src}")
        dst_path.parent.mkdir(parents=True, exist_ok=True)
        is_dir = src_path.is_dir()
        if is_dir:
            shutil.copytree(src_path, dst_path, dirs_exist_ok=True)
        else:
            shutil.copy2(src_path, dst_path)
        return CopyResult(src=src, dst=dst, is_dir=is_dir)
