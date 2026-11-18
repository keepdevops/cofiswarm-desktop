"""Chunk dispatch and embed-window enforcement.

Per-language splitters live in orchestration/rag/_chunkers/ — they were moved
there once this module passed the ~250 LOC guideline, as its header had said
they should be. What stays here is the part that is about the STORE rather than
any language: picking a splitter by extension, and making sure whatever comes
back actually fits the embedding server's window.

The names re-exported below (Chunk, DEFAULT_WINDOW, DEFAULT_OVERLAP,
CHARS_PER_TOKEN, EMBED_TOKEN_LIMIT, MAX_CHUNK_CHARS, _chunk_window) are part of
this module's existing import surface — rag/__init__.py, rag/embed.py and the
rag tests reach for them here — so they stay importable from this path.
"""
from __future__ import annotations

import logging
from pathlib import Path

from ._chunkers import (
    CHARS_PER_TOKEN, DEFAULT_OVERLAP, DEFAULT_WINDOW, EMBED_TOKEN_LIMIT,
    MAX_CHUNK_CHARS, Chunk, chunk_braces, chunk_cpp, chunk_python, chunk_window,
    split_on_lines,
)

logger = logging.getLogger(__name__)

# Pre-split names kept importable from this module (see the docstring).
_chunk_window = chunk_window
_chunk_python = chunk_python
_chunk_cpp = chunk_cpp
_chunk_braces = chunk_braces
_split_on_lines = split_on_lines

__all__ = [
    "CHARS_PER_TOKEN",
    "Chunk",
    "DEFAULT_OVERLAP",
    "DEFAULT_WINDOW",
    "EMBED_TOKEN_LIMIT",
    "MAX_CHUNK_CHARS",
    "chunk_text",
]


def chunk_text(
    source_path: str,
    text: str,
    *,
    window: int = DEFAULT_WINDOW,
    overlap: int = DEFAULT_OVERLAP,
    count_tokens=None,
) -> list[Chunk]:
    """Dispatch to the right splitter based on file extension.

    COUNT_TOKENS, when given, is a callable returning the true token count for a
    string (LlamaEmbedder.count_tokens uses llama-server's /tokenize). Without it
    the size cap falls back to a worst-case character estimate.

    Every return goes through _enforce_embed_limit(): an AST chunk for one long
    function exceeds the embedder's 512-token window as readily as a prose
    window does, and an oversized chunk is dropped by the server, not truncated.
    """
    ext = Path(source_path).suffix.lower()
    if ext == ".py":
        try:
            return _enforce_embed_limit(chunk_python(source_path, text),
                                        count_tokens=count_tokens)
        except SyntaxError as exc:
            logger.error("python AST parse failed for %s: %s — falling back to window",
                         source_path, exc)
    if ext in {".cpp", ".cc", ".cxx", ".h", ".hpp", ".c"}:
        return _enforce_embed_limit(chunk_cpp(source_path, text),
                                    count_tokens=count_tokens)
    if ext in {".ts", ".tsx", ".js", ".jsx"}:
        return _enforce_embed_limit(chunk_braces(source_path, text, lang=ext.lstrip(".")),
                                    count_tokens=count_tokens)
    return _enforce_embed_limit(
        chunk_window(source_path, text, window=window, overlap=overlap),
        count_tokens=count_tokens)


def _split_to_token_limit(content: str, count_tokens, limit: int,
                          depth: int = 0) -> list[str]:
    """Halve CONTENT on line boundaries until every piece fits LIMIT tokens.

    Recursive halving costs O(log n) tokenizer calls per oversized chunk rather
    than one per line. The depth guard stops a pathological input (one enormous
    unsplittable line) from recursing forever — past it we fall back to the
    character cap, which always terminates.
    """
    if count_tokens(content) <= limit:
        return [content]
    if depth >= 8:
        return split_on_lines(content, MAX_CHUNK_CHARS)
    lines = content.splitlines()
    if len(lines) < 2:
        return split_on_lines(content, MAX_CHUNK_CHARS)
    mid = len(lines) // 2
    return (_split_to_token_limit("\n".join(lines[:mid]), count_tokens, limit, depth + 1)
            + _split_to_token_limit("\n".join(lines[mid:]), count_tokens, limit, depth + 1))


def _enforce_embed_limit(chunks: list[Chunk], limit: int = MAX_CHUNK_CHARS,
                         count_tokens=None,
                         token_limit: int = EMBED_TOKEN_LIMIT) -> list[Chunk]:
    """Re-split any chunk the embedding server would reject, renumbering idx.

    With COUNT_TOKENS the split is exact; without it we fall back to the
    character cap, which has to assume the worst-case ratio (see CHARS_PER_TOKEN).

    chunk_idx must stay contiguous: it is half of the (source_path, chunk_idx)
    primary key in the store, so a gap or a duplicate silently drops or
    overwrites a row on upsert.
    """
    def oversized(text: str) -> bool:
        if count_tokens is None:
            return len(text) > limit
        return count_tokens(text) > token_limit

    if not any(oversized(c.content) for c in chunks):
        return chunks
    out: list[Chunk] = []
    for c in chunks:
        if not oversized(c.content):
            out.append(Chunk(c.source_path, len(out), c.content, c.metadata))
            continue
        if count_tokens is None:
            parts = split_on_lines(c.content, limit)
        else:
            parts = [p for p in _split_to_token_limit(c.content, count_tokens, token_limit)
                     if p.strip()]
        logger.info("chunk %s#%d (%d chars) exceeds the embed window — split into %d",
                    c.source_path, c.chunk_idx, len(c.content), len(parts))
        for part_no, part in enumerate(parts):
            meta = dict(c.metadata)
            meta["split_from"] = c.chunk_idx
            meta["split_part"] = part_no
            out.append(Chunk(c.source_path, len(out), part, meta))
    return out
