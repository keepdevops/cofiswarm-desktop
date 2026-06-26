"""Per-session file workspace sidecar — gives the CodeMirror editor real,
sandboxed filesystem access (list/read/write/copy) validated through Pydantic.
"""
from .service import main, make_files_app, register_files_routes
from .session import SessionWorkspace, infer_language

__all__ = [
    "main",
    "make_files_app",
    "register_files_routes",
    "SessionWorkspace",
    "infer_language",
]
