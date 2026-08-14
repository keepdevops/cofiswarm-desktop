"""Per-language splitters, extracted from chunker.py once it passed ~250 LOC.

chunker.py keeps the parts that are about the STORE rather than the language:
extension dispatch and the embed-window enforcement every splitter's output goes
through. Everything here is a pure text -> list[Chunk] function with no
knowledge of embedders or token limits.

Adding a language means adding a module here and one dispatch line in
chunker.py; the size cap applies automatically because chunk_text() enforces it
on every return path.
"""
from .base import (
    CHARS_PER_TOKEN, DEFAULT_OVERLAP, DEFAULT_WINDOW, EMBED_TOKEN_LIMIT,
    MAX_CHUNK_CHARS, Chunk, split_on_lines,
)
from .braces import chunk_braces
from .cpp import chunk_cpp
from .python import chunk_python
from .window import chunk_window

__all__ = [
    "CHARS_PER_TOKEN",
    "Chunk",
    "DEFAULT_OVERLAP",
    "DEFAULT_WINDOW",
    "EMBED_TOKEN_LIMIT",
    "MAX_CHUNK_CHARS",
    "chunk_braces",
    "chunk_cpp",
    "chunk_python",
    "chunk_window",
    "split_on_lines",
]
