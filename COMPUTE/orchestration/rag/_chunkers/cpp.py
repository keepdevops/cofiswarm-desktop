"""C/C++ splitter — brace-balanced top-level function bodies."""
from __future__ import annotations

import re

from .base import Chunk
from .window import chunk_window

_CPP_DECL = re.compile(
    r"^[A-Za-z_][\w:<>,\s\*&]*?\b([A-Za-z_]\w*)\s*\([^;{]*\)\s*(?:const\s*)?\{",
    re.MULTILINE,
)


def chunk_cpp(source_path: str, text: str) -> list[Chunk]:
    """Split on top-level brace-balanced blocks. Heuristic — robust enough for retrieval."""
    chunks: list[Chunk] = []
    starts = [(m.start(), m.group(1)) for m in _CPP_DECL.finditer(text)]
    if not starts:
        return chunk_window(source_path, text)

    bounds: list[tuple[int, int, str]] = []
    for i, (pos, name) in enumerate(starts):
        end = starts[i + 1][0] if i + 1 < len(starts) else len(text)
        # Try to find the matching closing brace from pos.
        depth = 0
        cursor = pos
        while cursor < end:
            c = text[cursor]
            if c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    cursor += 1
                    break
            cursor += 1
        bounds.append((pos, min(cursor, end), name))

    for idx, (a, b, name) in enumerate(bounds):
        chunks.append(Chunk(
            source_path=source_path,
            chunk_idx=idx,
            content=text[a:b],
            metadata={"lang": "cpp", "name": name},
        ))
    return chunks
