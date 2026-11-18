"""Embedding interface + the per-platform production embedders.

Three implementations, one per situation:
  * MLXEmbedder   — macOS/Metal. Needs mlx_embedding_models, which is Apple-only.
  * LlamaEmbedder — Linux/CUDA (and any llama.cpp build). Talks to a dedicated
                    `llama-server --embedding` over /v1/embeddings.
  * HashEmbedder  — deterministic token hashes. Tests/CI only; NO semantics.

All three emit 768-d vectors to match the chunks.embedding vector(768) column.
Ingest and query must use the SAME one — mixing them puts documents and queries
in different vector spaces and retrieval silently returns nonsense.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import os
import time
import urllib.error
import urllib.request
from abc import ABC, abstractmethod
from typing import Sequence

logger = logging.getLogger(__name__)

EMBED_DIM = 768


class Embedder(ABC):
    dim: int = EMBED_DIM

    @abstractmethod
    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        ...


class HashEmbedder(Embedder):
    """Deterministic, MLX-free embeddings for tests. Not semantically useful."""

    def __init__(self, dim: int = EMBED_DIM) -> None:
        self.dim = dim

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        from orchestration.telemetry.metrics import RAG_EMBED_SECONDS
        start = time.perf_counter()
        try:
            return [self._vec(t) for t in texts]
        finally:
            RAG_EMBED_SECONDS.observe(time.perf_counter() - start)

    def _vec(self, text: str) -> list[float]:
        out = [0.0] * self.dim
        tokens = text.split() or [text]
        for tok in tokens:
            h = hashlib.blake2b(tok.encode("utf-8"), digest_size=16).digest()
            for i, byte in enumerate(h):
                out[(i * 7) % self.dim] += (byte - 128) / 128.0
        norm = math.sqrt(sum(x * x for x in out)) or 1.0
        return [x / norm for x in out]


class MLXEmbedder(Embedder):
    """MLX-backed embedder via mlx-embedding-models. Lazy-loads on first call.

    Default model is bge-small-en-v1.5 (384-d) — fast on Apple Silicon and
    available in mlx-embedding-models' built-in registry. Pass a registry
    key or HuggingFace repo id to use a different model.
    """

    # bge-base = 768-d. Matches the chunks.embedding vector(768) column.
    DEFAULT_MODEL = "bge-base"
    DEFAULT_DIM = 768

    def __init__(self, model_id: str = DEFAULT_MODEL, dim: int | None = None,
                 batch_size: int = 32, max_length: int = 512) -> None:
        self.model_id = model_id
        self.dim = dim or self.DEFAULT_DIM
        self.batch_size = batch_size
        self.max_length = max_length
        self._model = None  # filled on first embed()

    def _ensure_loaded(self) -> None:
        if self._model is not None:
            return
        # Local-first: load only weights already on disk. brewctl rag does not
        # source matrix-env.sh, so this cannot rely on it, and huggingface_hub reads
        # these once at import. Setting either to 0 is the deliberate way to fetch.
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
        # With fetching allowed, huggingface_hub logs every probe through httpx at
        # INFO. Quiet that so it doesn't flood the RAG logs on every load.
        logging.getLogger("httpx").setLevel(logging.WARNING)
        try:
            from mlx_embedding_models.embedding import EmbeddingModel
        except ImportError as exc:
            logger.error("mlx-embedding-models not installed: %s", exc)
            raise
        try:
            self._model = EmbeddingModel.from_registry(self.model_id)
        except Exception:
            logger.info("MLXEmbedder: registry miss for %s, trying HF repo id",
                        self.model_id)
            try:
                self._model = EmbeddingModel.from_pretrained(self.model_id)
            except Exception as exc:
                logger.error("MLXEmbedder: cannot load %s: %s", self.model_id, exc)
                raise RuntimeError(
                    f"embedding model {self.model_id!r} could not be loaded. If its "
                    "weights are not on this machine yet, fetch them once with: "
                    "HF_HUB_OFFLINE=0 TRANSFORMERS_OFFLINE=0 "
                    "./ccc_scripts/brewctl rag query test"
                ) from exc
        emitted = getattr(self._model, "dim", None) or getattr(
            self._model, "embedding_dim", None)
        if isinstance(emitted, int) and emitted > 0:
            self.dim = emitted
        # transformers >= 4.44 removed batch_encode_plus; patch it back as an
        # alias for __call__ so mlx-embedding-models 0.0.x continues to work.
        tok = getattr(self._model, "tokenizer", None)
        if tok is not None and not callable(getattr(tok, "batch_encode_plus", None)):
            tok.batch_encode_plus = tok.__call__

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        from orchestration.telemetry.metrics import RAG_EMBED_SECONDS

        if not texts:
            return []
        start = time.perf_counter()
        try:
            self._ensure_loaded()
            arr = self._model.encode(
                list(texts),
                batch_size=self.batch_size,
            )
            return [list(map(float, row)) for row in arr]
        except Exception as exc:
            logger.error("MLXEmbedder.embed failed for %d texts: %s",
                         len(texts), exc)
            raise
        finally:
            RAG_EMBED_SECONDS.observe(time.perf_counter() - start)


class LlamaEmbedder(Embedder):
    """llama.cpp-backed embedder — the Linux/CUDA counterpart to MLXEmbedder.

    Posts to a dedicated `llama-server --embedding --pooling mean` on its
    OpenAI-compatible /v1/embeddings route, so the same CUDA build that serves
    the chat agents also produces embeddings, on the GPU, with no extra runtime.

    Default model is bge-base-en-v1.5 (768-d), which matches the
    chunks.embedding vector(768) column exactly — no migration needed.

    This exists because neither alternative works here: MLXEmbedder imports
    mlx_embedding_models (Apple Silicon only), and HashEmbedder is a bag of
    token hashes with no semantics. On Linux this is the only embedder that
    produces meaningful vectors.
    """

    # No fixed URL: the server listens on the named stack port RAG_EMBED_PORT,
    # which `brewctl up` also reads, so moving the port moves both.
    DEFAULT_DIM = 768

    def __init__(self, base_url: str | None = None, dim: int | None = None,
                 batch_size: int = 32, timeout: float = 120.0) -> None:
        self.base_url = (base_url or os.environ.get("RAG_EMBED_URL")
                         or self.default_url()).rstrip("/")
        self.dim = dim or self.DEFAULT_DIM
        self.batch_size = batch_size
        self.timeout = timeout

    @staticmethod
    def default_url() -> str:
        from orchestration.stack_ports import stack_port
        return f"http://127.0.0.1:{stack_port('RAG_EMBED_PORT')}"

    def count_tokens(self, text: str) -> int:
        """Exact token count from the embedding server's own /tokenize route.

        The chunker needs this because no chars-per-token constant is safe: on
        this model the ratio runs 6.03 for prose but 1.87 for the ASCII diagrams
        agents emit, so a fixed estimate either drops chunks or shreds them. An
        over-long input is rejected outright (HTTP 500), losing the document, so
        it is worth one extra call to be exact.

        Falls back to the conservative character estimate if /tokenize is
        unavailable — an older llama-server build, or a different embedder
        behind RAG_EMBED_URL — rather than failing the ingest.
        """
        # add_special=true is REQUIRED, not a refinement. /tokenize defaults it
        # to false, but /v1/embeddings prepends [CLS] and appends [SEP] — so the
        # default undercounts by exactly 2 and a chunk measured at 511 arrives as
        # 513 and is rejected. That is precisely how a chunk survived the splitter
        # and still failed to embed.
        payload = json.dumps({"content": text, "add_special": True}).encode()
        req = urllib.request.Request(
            f"{self.base_url}/tokenize", data=payload,
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return len(json.loads(resp.read().decode())["tokens"])
        except (urllib.error.URLError, OSError, ValueError, KeyError) as exc:
            logger.error("LlamaEmbedder /tokenize unavailable at %s (%s) — "
                         "falling back to the character estimate",
                         self.base_url, exc)
            from .chunker import CHARS_PER_TOKEN
            return int(len(text) / CHARS_PER_TOKEN) + 1

    def _post_batch(self, texts: list[str]) -> list[list[float]]:
        """Blocking POST of one batch. Raises on any failure — never returns
        partial or zero vectors, which would silently poison the vector store."""
        payload = json.dumps({"input": texts}).encode()
        req = urllib.request.Request(
            f"{self.base_url}/v1/embeddings", data=payload,
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                body = json.loads(resp.read().decode())
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode(errors="replace")[:300]
            logger.error("LlamaEmbedder HTTP %s from %s: %s",
                         exc.code, self.base_url, detail)
            raise
        except (urllib.error.URLError, OSError) as exc:
            logger.error("LlamaEmbedder cannot reach %s: %s — is the embedding "
                         "server running? (brewctl up starts it)", self.base_url, exc)
            raise

        rows = body.get("data")
        if not isinstance(rows, list) or len(rows) != len(texts):
            logger.error("LlamaEmbedder: expected %d embeddings, got %r",
                         len(texts), (len(rows) if isinstance(rows, list) else rows))
            raise ValueError("embedding count mismatch from llama-server")

        # The server tags each row with its input index; do not trust list order.
        rows = sorted(rows, key=lambda r: r.get("index", 0))
        out: list[list[float]] = []
        for r in rows:
            vec = r.get("embedding")
            if not isinstance(vec, list) or len(vec) != self.dim:
                logger.error("LlamaEmbedder: expected dim %d, got %s. The served "
                             "model must match the chunks.embedding column.",
                             self.dim, (len(vec) if isinstance(vec, list) else type(vec)))
                raise ValueError("embedding dimension mismatch")
            out.append([float(x) for x in vec])
        return out

    async def embed(self, texts: Sequence[str]) -> list[list[float]]:
        from orchestration.telemetry.metrics import RAG_EMBED_SECONDS

        if not texts:
            return []
        start = time.perf_counter()
        try:
            out: list[list[float]] = []
            batch = list(texts)
            for i in range(0, len(batch), self.batch_size):
                chunk = batch[i:i + self.batch_size]
                out.extend(await asyncio.to_thread(self._post_batch, chunk))
            return out
        except Exception as exc:
            logger.error("LlamaEmbedder.embed failed for %d texts: %s",
                         len(texts), exc)
            raise
        finally:
            RAG_EMBED_SECONDS.observe(time.perf_counter() - start)
