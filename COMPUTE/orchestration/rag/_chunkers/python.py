"""AST-based Python splitter — one chunk per top-level function or class."""
from __future__ import annotations

import ast

from .base import Chunk
from .window import chunk_window


def chunk_python(source_path: str, text: str) -> list[Chunk]:
    tree = ast.parse(text)
    lines = text.splitlines()
    chunks: list[Chunk] = []
    for idx, node in enumerate(
        n for n in tree.body
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
    ):
        start = node.lineno - 1
        end = getattr(node, "end_lineno", start + 1) or start + 1
        content = "\n".join(lines[start:end])
        chunks.append(Chunk(
            source_path=source_path,
            chunk_idx=idx,
            content=content,
            metadata={"lang": "python", "kind": type(node).__name__, "name": node.name,
                      "lineno": node.lineno},
        ))
    if not chunks:  # module-level only
        return chunk_window(source_path, text)
    return chunks
