"""AST-aware code chunker with line-window fallback for unknown file types.

Per-language splitters live in this single module; if/when this grows past
~250 LOC, split per-language helpers into orchestration/rag/_chunkers/.
"""
from __future__ import annotations

import ast
import logging
import re
from dataclasses import dataclass
from pathlib import Path

logger = logging.getLogger(__name__)

DEFAULT_WINDOW = 60   # lines per chunk for fallback
DEFAULT_OVERLAP = 8

# Hard upper bound on chunk size, in characters.
#
# bge-base-en-v1.5 (the Linux default embedder) is a 512-token model, and
# lifecycle/full.py starts its server with `-c 2048 --parallel 4`, i.e. 512
# tokens per slot. llama.cpp REJECTS an oversized embedding input outright —
# HTTP 500 "input (N tokens) is too large to process" — so the whole ingest
# fails and that content never reaches the vector store.
#
# A line window cannot prevent this on its own: 60 lines of code is small, but
# 60 lines of agent prose is not, which is why /ingest-agent hit it first.
# Applied centrally in chunk_text() so every splitter is covered — an AST
# chunk for one long function can exceed 512 tokens just as easily.
EMBED_TOKEN_LIMIT = 512

# Chars-per-token for the OFFLINE fallback, when no tokenizer is available.
#
# There is no safe average here — measured against bge's own tokenizer on this
# box, the ratio swings by more than 3x with content type:
#     English prose      6.03 chars/token
#     markdown + code    2.93
#     ASCII box diagram  1.87   <- architect agents are prompted to emit these
# So the fallback uses the worst case. It over-fragments prose, which costs a
# little retrieval granularity; guessing high instead drops the chunk outright,
# which costs the whole document. Callers that CAN tokenize should pass
# count_tokens to chunk_text() and get exact splits instead.
CHARS_PER_TOKEN = 1.8
MAX_CHUNK_CHARS = int(EMBED_TOKEN_LIMIT * CHARS_PER_TOKEN)


@dataclass(frozen=True)
class Chunk:
    source_path: str
    chunk_idx: int
    content: str
    metadata: dict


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
            return _enforce_embed_limit(_chunk_python(source_path, text), count_tokens=count_tokens)
        except SyntaxError as exc:
            logger.error("python AST parse failed for %s: %s — falling back to window",
                         source_path, exc)
    if ext in {".cpp", ".cc", ".cxx", ".h", ".hpp", ".c"}:
        return _enforce_embed_limit(_chunk_cpp(source_path, text), count_tokens=count_tokens)
    if ext in {".ts", ".tsx", ".js", ".jsx"}:
        return _enforce_embed_limit(_chunk_braces(source_path, text, lang=ext.lstrip(".")),
                                    count_tokens=count_tokens)
    return _enforce_embed_limit(
        _chunk_window(source_path, text, window=window, overlap=overlap),
        count_tokens=count_tokens)


def _split_on_lines(content: str, limit: int) -> list[str]:
    """Split CONTENT into pieces of at most LIMIT chars, preferring line breaks.

    A single line longer than LIMIT (minified JS, a long prose paragraph, a
    base64 blob) cannot be split on a newline, so it is cut hard rather than
    emitted oversized — a hard cut still embeds, an oversized chunk does not.
    """
    pieces: list[str] = []
    buf: list[str] = []
    size = 0
    for line in content.splitlines():
        while len(line) > limit:
            if buf:
                pieces.append("\n".join(buf))
                buf, size = [], 0
            pieces.append(line[:limit])
            line = line[limit:]
        # +1 for the newline that rejoins this line to the buffer.
        if buf and size + len(line) + 1 > limit:
            pieces.append("\n".join(buf))
            buf, size = [], 0
        buf.append(line)
        size += len(line) + 1
    if buf:
        pieces.append("\n".join(buf))
    return [p for p in pieces if p.strip()]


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
        return _split_on_lines(content, MAX_CHUNK_CHARS)
    lines = content.splitlines()
    if len(lines) < 2:
        return _split_on_lines(content, MAX_CHUNK_CHARS)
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
            parts = _split_on_lines(c.content, limit)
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


def _chunk_python(source_path: str, text: str) -> list[Chunk]:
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
        return _chunk_window(source_path, text)
    return chunks


_CPP_DECL = re.compile(
    r"^[A-Za-z_][\w:<>,\s\*&]*?\b([A-Za-z_]\w*)\s*\([^;{]*\)\s*(?:const\s*)?\{",
    re.MULTILINE,
)


def _chunk_cpp(source_path: str, text: str) -> list[Chunk]:
    """Split on top-level brace-balanced blocks. Heuristic — robust enough for retrieval."""
    chunks: list[Chunk] = []
    starts = [(m.start(), m.group(1)) for m in _CPP_DECL.finditer(text)]
    if not starts:
        return _chunk_window(source_path, text)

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


_BRACE_BLOCK = re.compile(
    r"(?:export\s+)?(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)\s*[^{;]*\{",
)


def _chunk_braces(source_path: str, text: str, *, lang: str) -> list[Chunk]:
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
        return _chunk_window(source_path, text)
    return chunks


def _chunk_window(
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
