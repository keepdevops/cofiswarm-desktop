"""brewctl up / down — orchestrate the full stack (pgvector + sidecar + UI).

up:    rag-docker-compose up → wait pgvector → spawn rag ingest sidecar → run_launch
down:  run_shutdown → kill sidecar :8001 → optionally rag-docker-compose down
"""
from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import time
from pathlib import Path

from ._proc import kill_pids, lsof_pids_on_port
from .launch import _source_env_file, run_launch
from .shutdown import run_shutdown

logger = logging.getLogger(__name__)

REPO = Path(__file__).resolve().parents[3]
SIDECAR_PORT = 8001
RAG_WRAPPER = REPO / "ccc_scripts" / "rag-docker-compose.sh"
SIDECAR_SCRIPT = REPO / "ccc_scripts" / "rag-ingest-server.py"
COORD_CONFIG = REPO / "ccc_config" / "coordinator.json"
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
    raw = os.environ.get("RAG_EMBED_PORT", "8090").strip()
    try:
        return int(raw)
    except ValueError:
        logger.error("RAG_EMBED_PORT=%r is not an integer — using 8090", raw)
        return 8090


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


def rag_embedder() -> str:
    """Single source of truth for the RAG embedder.

    The ingest sidecar (which also serves /embed for query-time embedding), the
    background auto-index, and the coordinator's query path must all use the same
    embedder — otherwise ingested documents and queries land in different 768-d
    vector spaces and retrieval silently returns irrelevant chunks (no dimension
    error is raised). Resolution order:
        RAG_INGEST_EMBEDDER env → config/coordinator.json rag.embedder
        → platform default ('mlx' on Darwin, 'llama' elsewhere).

    'mlx' is ignored on Linux even if env/config name it: mlx_embedding_models
    does not install there, and treating it as valid would ImportError on first
    embed.
    """
    fallback = _platform_default_embedder()

    def _usable(name: str | None) -> str | None:
        if name not in VALID_EMBEDDERS:
            return None
        if name == "mlx" and sys.platform != "darwin":
            logger.error("rag: embedder 'mlx' is Apple Silicon only; using %r on %s",
                         fallback, sys.platform)
            return None
        return name

    env = os.environ.get("RAG_INGEST_EMBEDDER")
    picked = _usable(env)
    if picked:
        return picked
    try:
        cfg = json.loads(COORD_CONFIG.read_text())
        emb = (cfg.get("rag") or {}).get("embedder")
        picked = _usable(emb)
        if picked:
            return picked
        if emb not in VALID_EMBEDDERS:
            logger.error("rag: %s rag.embedder=%r invalid; falling back to %r",
                         COORD_CONFIG, emb, fallback)
    except Exception as exc:
        logger.error("rag: could not read embedder from %s: %s; using %r",
                     COORD_CONFIG, exc, fallback)
    return fallback


def _run(cmd: list[str], **kw) -> int:
    return subprocess.run(cmd, cwd=REPO, **kw).returncode


def _wait_port(port: int, timeout: float = 15.0) -> bool:
    import socket
    end = time.time() + timeout
    while time.time() < end:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.3)
            try:
                s.connect(("127.0.0.1", port))
                return True
            except OSError:
                time.sleep(0.2)
    return False


def _pgvector_up() -> int:
    if not RAG_WRAPPER.is_file():
        logger.error("rag-docker-compose.sh missing at %s", RAG_WRAPPER)
        print(f"FATAL: {RAG_WRAPPER} not found")
        return 2
    print("Starting pgvector ...")
    rc = _run(["bash", str(RAG_WRAPPER), "up"])
    if rc != 0:
        logger.error("rag-docker-compose up failed rc=%d", rc)
        print(f"FATAL: pgvector failed to start (rc={rc})")
        return rc
    rc = _run(["bash", str(RAG_WRAPPER), "wait"])
    if rc != 0:
        logger.error("pgvector did not become ready (rc=%d)", rc)
        return rc
    return 0


def _embed_server_up() -> int:
    """Start the llama-server that backs LlamaEmbedder. No-op for other embedders.

    This is a plain embedding server, deliberately NOT an entry in
    ccc_config/agents/: agents are chat endpoints the coordinator may route a
    prompt to, and an --embedding server answers no chat request. Keeping it out
    of the roster is what stops the router from ever selecting it.
    """
    if rag_embedder() != "llama":
        return 0
    port = _embed_port()
    if lsof_pids_on_port(port):
        print(f"Embedding server already on :{port}, skipping spawn")
        return 0

    binary = os.environ.get("MATRIX_LLAMA_SERVER", "")
    if not binary or not os.access(binary, os.X_OK):
        logger.error("MATRIX_LLAMA_SERVER=%r is not executable — cannot start the "
                     "embedding server", binary)
        print("FATAL: no usable llama-server for the RAG embedder.")
        print("  Set MATRIX_LLAMA_SERVER (matrix-env.local.sh), or set")
        print("  ccc_config/coordinator.json rag.embedder to 'hash', or rag.enabled=false.")
        return 4

    model_dir = os.environ.get("MATRIX_MODEL_DIR", "/opt/matrix/models")
    model = os.environ.get("RAG_EMBED_MODEL",
                           f"{model_dir}/embed/bge-base-en-v1.5-f16.gguf")
    if not os.path.isfile(model):
        logger.error("embedding model missing: %s", model)
        print(f"FATAL: embedding model not found at {model}")
        print("  Fetch it with: ./ccc_scripts/models_hf.sh   (or set RAG_EMBED_MODEL)")
        return 5

    # bge-base is 768-d and must stay 768-d: that is the width of the
    # chunks.embedding vector(768) column. --pooling mean matches how
    # bge-base-en-v1.5 was trained; changing it changes the vector space.
    ngl = os.environ.get("RAG_EMBED_GPU_LAYERS", "99")
    print(f"Starting RAG embedding server on :{port} "
          f"({os.path.basename(model)}, n_gpu_layers={ngl}) ...")
    logs = REPO / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    log_fp = open(logs / "rag-embed-server.log", "ab")
    # bge-base-en-v1.5 was trained at 512 tokens; llama.cpp caps each slot to
    # that regardless. Ask for 4 slots x 512 explicitly rather than letting a
    # larger -c be silently truncated ("slot context exceeds the training
    # context of the model - capping"), which reads like a misconfiguration.
    # 4 slots also lets the sidecar's batches embed concurrently.
    proc = subprocess.Popen(
        [binary, "-m", model, "--embedding", "--pooling", "mean",
         "-c", "2048", "--parallel", "4",
         "--n-gpu-layers", ngl, "--fit", "off",
         "--host", os.environ.get("MATRIX_BIND_HOST", "127.0.0.1"),
         "--port", str(port)],
        cwd=REPO, env=os.environ.copy(),
        stdout=log_fp, stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    if not _wait_port(port, timeout=90.0):
        logger.error("embedding server did not bind :%d (pid=%d)", port, proc.pid)
        print(f"FATAL: embedding server pid={proc.pid} never bound :{port}")
        print("  See logs/rag-embed-server.log")
        return 6
    print(f"  embedding server pid={proc.pid} ready")
    return 0


def _embed_server_down() -> None:
    port = _embed_port()
    pids = lsof_pids_on_port(port)
    if not pids:
        print(f"  no embedding server on :{port}")
        return
    print(f"  stopping embedding server :{port} pids={pids}")
    survivors = kill_pids(pids)
    if survivors:
        logger.error("embedding server pids still alive: %s", survivors)


def _sidecar_up() -> int:
    if not SIDECAR_SCRIPT.is_file():
        logger.error("sidecar script missing at %s", SIDECAR_SCRIPT)
        print(f"FATAL: {SIDECAR_SCRIPT} not found")
        return 2
    if lsof_pids_on_port(SIDECAR_PORT):
        print(f"Sidecar already running on :{SIDECAR_PORT}, skipping spawn")
        return 0
    embedder = rag_embedder()
    print(f"Starting RAG ingest sidecar on :{SIDECAR_PORT} (embedder={embedder}) ...")
    logs = REPO / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    log_fp = open(logs / "rag-sidecar.log", "ab")
    # Pin the embedder explicitly (flag is authoritative; env is belt-and-suspenders
    # for any child that reads RAG_INGEST_EMBEDDER) so the sidecar's /embed matches
    # the embedder used to index documents.
    env = os.environ.copy()
    env["RAG_INGEST_EMBEDDER"] = embedder
    proc = subprocess.Popen(
        [sys.executable, str(SIDECAR_SCRIPT), "--embedder", embedder],
        cwd=REPO, env=env,
        stdout=log_fp, stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    if not _wait_port(SIDECAR_PORT, timeout=15.0):
        logger.error("sidecar did not bind :%d (pid=%d)", SIDECAR_PORT, proc.pid)
        print(f"FATAL: sidecar pid={proc.pid} never bound :{SIDECAR_PORT}")
        print(f"  See logs/rag-sidecar.log")
        return 3
    print(f"  sidecar pid={proc.pid} ready")
    return 0


def _auto_index(index_path: Path) -> None:
    """Kick off background re-index of index_path using the configured embedder.

    Uses the same embedder as the sidecar/coordinator (rag_embedder()) so indexed
    documents and query embeddings share one vector space.
    """
    brewctl = REPO / "ccc_scripts" / "brewctl"
    logs = REPO / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    log_fp = open(logs / "rag-autoindex.log", "ab")
    cmd = [sys.executable, str(brewctl), "rag", "index", str(index_path),
           "--embedder", rag_embedder()]
    proc = subprocess.Popen(
        cmd, cwd=REPO, env=os.environ.copy(),
        stdout=log_fp, stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    print(f"  auto-index pid={proc.pid} indexing {index_path} → logs/rag-autoindex.log")


def run_up(no_rag: bool = False, no_index: bool = False, index_path: Path | None = None) -> int:
    print("=" * 60)
    print("SWARM MATRIX up" + (" (no-rag)" if no_rag else ""))
    _load_project_env()
    if not no_rag:
        rc = _pgvector_up()
        if rc != 0:
            return rc
        # Before the sidecar: the sidecar's first act is to construct its
        # embedder, and LlamaEmbedder's first embed() call would fail against a
        # port nothing is listening on yet.
        rc = _embed_server_up()
        if rc != 0:
            return rc
        rc = _sidecar_up()
        if rc != 0:
            return rc
        # History-only by default: the RAG is fed live via /ingest-agent
        # (keyed agent://…) and the sessions backfill. We do NOT crawl the
        # repo for source files unless a directory is explicitly requested
        # via --index-path, so application code never leaks into the store.
        if not no_index and index_path is not None:
            print(f"Auto-indexing {index_path} in background ...")
            _auto_index(index_path)
        else:
            print("Skipping filesystem auto-index (session/chat history only); "
                  "pass --index-path DIR to index a directory.")
    return run_launch()


def _sidecar_down() -> None:
    pids = lsof_pids_on_port(SIDECAR_PORT)
    if not pids:
        print(f"  no sidecar on :{SIDECAR_PORT}")
        return
    print(f"  stopping sidecar :{SIDECAR_PORT} pids={pids}")
    survivors = kill_pids(pids)
    if survivors:
        logger.error("sidecar pids still alive: %s", survivors)


def _pgvector_down() -> int:
    if not RAG_WRAPPER.is_file():
        logger.error("rag-docker-compose.sh missing at %s", RAG_WRAPPER)
        return 0
    print("Stopping pgvector ...")
    return _run(["bash", str(RAG_WRAPPER), "down"])


def run_down(full: bool = False) -> int:
    # Same overlay as run_up: _embed_server_down() must look at the port the
    # server actually bound (RAG_EMBED_PORT), not the 8090 default.
    _load_project_env()
    rc = run_shutdown()
    print("-" * 60)
    _sidecar_down()
    _embed_server_down()
    if full:
        rc2 = _pgvector_down()
        if rc2 != 0:
            logger.error("pgvector down rc=%d", rc2)
            rc = rc or rc2
    else:
        print("  pgvector left running (use --full to also stop it)")
    return rc
