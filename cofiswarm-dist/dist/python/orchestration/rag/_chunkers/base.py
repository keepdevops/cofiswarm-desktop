"""Shared types, sizing constants and the line splitter used by every chunker.

Lives here rather than in chunker.py so the per-language splitters can import it
without importing chunker.py back — chunker.py imports THEM, and a cycle would
make `from orchestration.rag import chunk_text` fail at import time.
"""
from __future__ import annotations

from dataclasses import dataclass

DEFAULT_WINDOW = 60   # lines per chunk for fallback
DEFAULT_OVERLAP = 8

# Hard upper bound on chunk size.
#
# bge-base-en-v1.5 (the Linux default embedder) is a 512-token model, and
# lifecycle/full.py starts its server with `-c 2048 --parallel 4`, i.e. 512
# tokens per slot. llama.cpp REJECTS an oversized embedding input outright —
# HTTP 500 "input (N tokens) is too large to process" — so the whole ingest
# fails and that content never reaches the vector store.
#
# A line window cannot prevent this on its own: 60 lines of code is small, but
# 60 lines of agent prose is not, which is why /ingest-agent hit it first.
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


def split_on_lines(content: str, limit: int) -> list[str]:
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
