"""JS/TS splitter — brace-balanced function and class declarations."""
from __future__ import annotations

import re

from .base import Chunk
from .window import chunk_window

# Possessive quantifiers (Python 3.11+): the name and the header tail cannot trade
# characters back, so a long identifier with no "{" is not re-scanned quadratically.
# `\s*` before the tail was dropped because `[^{;]*` already matches whitespace.
_BRACE_BLOCK = re.compile(
    r"(?:export\s+)?(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*+)[^{;]*+\{",
)


def chunk_braces(source_path: str, text: str, *, lang: str) -> list[Chunk]:
    chunks: list[Chunk] = []
    for idx, m in enumerate(_BRACE_BLOCK.finditer(text)):
        start = m.start()
        depth = 0
        cursor = start
        while cursor < len(text):
            c = text[cursor]
            if c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    cursor += 1
                    break
            cursor += 1
        chunks.append(Chunk(
            source_path=source_path,
            chunk_idx=idx,
            content=text[start:cursor],
            metadata={"lang": lang, "name": m.group(1)},
        ))
    if not chunks:
        return chunk_window(source_path, text)
    return chunks
