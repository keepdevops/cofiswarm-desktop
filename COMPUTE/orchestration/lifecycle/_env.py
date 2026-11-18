"""Environment and embedder resolution for brewctl up/down (full.py).

Split out of full.py to keep it under the size limit. full.py re-exports every
name here, and these log under full.py's logger name, so callers and log
output are unchanged. Nothing here starts or stops a process.
"""
from __future__ import annotations

import logging
import os
import platform
import sys
from pathlib import Path

from cari_store.coord_config_repo import CoordConfigRepo

from ..stack_ports import stack_port
from .launch import _source_env_file

logger = logging.getLogger("orchestration.lifecycle.full")

REPO = Path(__file__).resolve().parents[3]
COORD_CONFIG = CoordConfigRepo.in_project(REPO).path
PROJECT_ENV = REPO / "ccc_scripts" / "matrix-env.sh"
VALID_EMBEDDERS = {"hash", "mlx", "llama"}

# Shell bookkeeping that `source ...; env` always reports differently from our
# own process; copying it back would rewrite our notion of cwd.
_ENV_SKIP = {"_", "SHLVL", "PWD", "OLDPWD"}


def _embed_port() -> int:
    """Port for the llama-server --embedding instance, read on every call.

    Not a module constant: RAG_EMBED_PORT arrives from matrix-env.local.sh, which
    _load_project_env() applies at run_up/run_down — after import froze it.
    """
    # A named stack port (stack-defaults.json), so the proxy never hands it to an
    # engine. A malformed value is logged and the table default used.
    return stack_port("RAG_EMBED_PORT")


def _load_project_env() -> None:
    """Apply matrix-env.sh (and the matrix-env.local.sh it sources) to os.environ.

    run_launch() overlays the same file, but only at the *end* of run_up — long
    after the RAG phase read MATRIX_LLAMA_SERVER / RAG_EMBED_MODEL / RAG_EMBED_PORT
    out of os.environ. Without this the embedding server sees none of the machine's
    overrides and up dies on an empty MATRIX_LLAMA_SERVER that local.sh does set.
    Only cofiswarm-2-launch.sh hid it, by exporting the variable itself first.
    """
    overlay = _source_env_file(PROJECT_ENV)
    if not overlay:
        logger.warning("no environment overlay from %s", PROJECT_ENV)
        return
    for key, value in overlay.items():
        if key in _ENV_SKIP or os.environ.get(key) == value:
            continue
        os.environ[key] = value


def _platform_default_embedder() -> str:
    """Embedder to use when nothing configures one.

    Platform-specific because the embedders are: MLXEmbedder imports
    mlx_embedding_models, which exists only on Apple Silicon, so defaulting a
    Linux box to 'mlx' guarantees an ImportError on the first embed. 'llama'
    runs anywhere llama.cpp does, which on this repo's Linux path is every host.
    """
    return "mlx" if sys.platform == "darwin" else "llama"


def _mlx_supported() -> bool:
    """Apple Silicon only. Mirrors ccc_scripts/swarm_profiles.mlx_unsupported_reason."""
    return sys.platform == "darwin" and platform.machine() == "arm64"


def rag_embedder() -> str:
    """See _resolve_embedder; 'mlx' on a host without MLX becomes 'llama', loudly.

    A config copied from a Mac (rag.embedder: mlx) or RAG_INGEST_EMBEDDER=mlx on
    Linux used to pass through and fail later as an ImportError on the first embed.
    """
    emb = _resolve_embedder()
    if emb == "mlx" and not _mlx_supported():
        logger.error("rag: embedder 'mlx' needs Apple Silicon macOS (this host is %s/%s); "
                     "using 'llama'", platform.system(), platform.machine())
        return "llama"
    return emb


def _resolve_embedder(coord: CoordConfigRepo | None = None) -> str:
    """Single source of truth for the RAG embedder.

    The ingest sidecar (which also serves /embed for query-time embedding), the
    background auto-index, and the coordinator's query path must all use the same
    embedder — otherwise ingested documents and queries land in different 768-d
    vector spaces and retrieval silently returns irrelevant chunks (no dimension
    error is raised). Resolution order:
        RAG_INGEST_EMBEDDER env → config/coordinator.json rag.embedder
        → platform default ('mlx' on Darwin, 'llama' elsewhere).
    """
    fallback = _platform_default_embedder()
    env = os.environ.get("RAG_INGEST_EMBEDDER")
    if env in VALID_EMBEDDERS:
        return env
    coord = coord or CoordConfigRepo(COORD_CONFIG)  # injected in tests
    try:
        emb = coord.rag_embedder()
        if emb in VALID_EMBEDDERS:
            return emb
        if emb is not None:
            logger.error("rag: %s rag.embedder=%r invalid; falling back to %r",
                         coord.path, emb, fallback)
    except (OSError, ValueError) as exc:  # the repo has logged the detail
        logger.error("rag: could not read embedder from %s: %s; using %r",
                     coord.path, exc, fallback)
    return fallback
