"""Sliding line-window splitter — the fallback for unknown file types.

Also the fallback every language splitter falls back TO when its own heuristic
finds nothing, so it must never itself fall back to anything.
"""
from __future__ import annotations

from .base import DEFAULT_OVERLAP, DEFAULT_WINDOW, Chunk


def chunk_window(
    source_path: str,
    text: str,
    *,
    window: int = DEFAULT_WINDOW,
    overlap: int = DEFAULT_OVERLAP,
) -> list[Chunk]:
    lines = text.splitlines()
    if not lines:
        return []
    chunks: list[Chunk] = []
    step = max(1, window - overlap)
    idx = 0
    i = 0
    while i < len(lines):
        block = lines[i : i + window]
        if not block:
            break
        chunks.append(Chunk(
            source_path=source_path,
            chunk_idx=idx,
            content="\n".join(block),
            metadata={"lang": "text", "line_start": i + 1, "line_end": i + len(block)},
        ))
        idx += 1
        i += step
    return chunks
