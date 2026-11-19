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

from cari_store import AgentLogsRepo
from orchestration.model_dir import default_model_dir

from ._owned import EMBED_SLOTS_DIR, embed_server_pids, owned_pids_on_port, stack_port
from ._proc import kill_pids, lsof_pids_on_port
from .launch import run_launch
from .shutdown import run_shutdown

from ._env import (  # noqa: F401  (re-exported: callers import these from full)
    COORD_CONFIG, PROJECT_ENV, VALID_EMBEDDERS, _ENV_SKIP, _embed_port,
    _load_project_env, _platform_default_embedder, rag_embedder,
)

logger = logging.getLogger(__name__)

REPO = Path(__file__).resolve().parents[3]
SIDECAR_PORT = stack_port("RAG_INGEST_PORT")  # the sidecar reads the same var
RAG_WRAPPER = REPO / "ccc_scripts" / "rag-docker-compose.sh"
SIDECAR_SCRIPT = REPO / "ccc_scripts" / "rag-ingest-server.py"


def _logs(logs: AgentLogsRepo | None) -> AgentLogsRepo:
    """The injected logs repository, or the project's launcher logs (the CLI edge's default)."""
    return logs or AgentLogsRepo.launcher_in_project(REPO)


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


def _embed_server_up(logs: AgentLogsRepo | None = None) -> int:
    """Start the llama-server that backs LlamaEmbedder. No-op for other embedders.

    This is a plain embedding server, deliberately NOT an entry in
    DATA/config/agents/: agents are chat endpoints the coordinator may route a
    prompt to, and an --embedding server answers no chat request. Keeping it out
    of the roster is what stops the router from ever selecting it.
    """
    if rag_embedder() != "llama":
        return 0
    port = _embed_port()
    if embed_server_pids(port):
        print(f"Embedding server already on :{port}, skipping spawn")
        return 0
    foreign = lsof_pids_on_port(port)
    if foreign:
        # Reusing it would send every embedding request to a process that is not
        # our embedder (a chat engine, another tool), and RAG would store its output.
        logger.error("RAG_EMBED_PORT %d is held by pids %s, which are not this "
                     "stack's embedding server", port, foreign)
        print(f"FATAL: port {port} (RAG_EMBED_PORT) is held by pid(s) {foreign}, not our "
              "embedding server. Stop it, or set RAG_EMBED_PORT to a free port.")
        return 8

    binary = os.environ.get("MATRIX_LLAMA_SERVER", "")
    if not binary or not os.access(binary, os.X_OK):
        logger.error("MATRIX_LLAMA_SERVER=%r is not executable — cannot start the "
                     "embedding server", binary)
        print("FATAL: no usable llama-server for the RAG embedder.")
        print("  Set MATRIX_LLAMA_SERVER (matrix-env.local.sh), or set")
        print("  DATA/config/coordinator.json rag.embedder to 'hash', or rag.enabled=false.")
        return 4

    model_dir = os.environ.get("MATRIX_MODEL_DIR") or default_model_dir()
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
    # --slot-save-path <slots>/embed is the ownership marker (_owned.py): it lets
    # `brewctl down` stop exactly this server, and llama-server exits at start-up
    # if the directory is missing.
    try:
        os.makedirs(EMBED_SLOTS_DIR, exist_ok=True)
    except OSError as exc:
        logger.error("cannot create %s for the embedding server: %s", EMBED_SLOTS_DIR, exc)
        print(f"FATAL: cannot create {EMBED_SLOTS_DIR}: {exc}")
        return 7
    print(f"Starting RAG embedding server on :{port} "
          f"({os.path.basename(model)}, n_gpu_layers={ngl}) ...")
    log_fp = _logs(logs).open_append("rag-embed-server")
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
         "--port", str(port), "--slot-save-path", EMBED_SLOTS_DIR],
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
    """Stop our embedding server. Only a listener carrying its marker is killed;
    anything else on the port (another tool's, an agent engine) is left."""
    port = _embed_port()
    pids = embed_server_pids(port)
    if not pids:
        print(f"  no embedding server on :{port}")
        return
    print(f"  stopping embedding server :{port} pids={pids}")
    survivors = kill_pids(pids)
    if survivors:
        logger.error("embedding server pids still alive: %s", survivors)


def _sidecar_up(logs: AgentLogsRepo | None = None) -> int:
    if not SIDECAR_SCRIPT.is_file():
        logger.error("sidecar script missing at %s", SIDECAR_SCRIPT)
        print(f"FATAL: {SIDECAR_SCRIPT} not found")
        return 2
    if lsof_pids_on_port(SIDECAR_PORT):
        print(f"Sidecar already running on :{SIDECAR_PORT}, skipping spawn")
        return 0
    embedder = rag_embedder()
    print(f"Starting RAG ingest sidecar on :{SIDECAR_PORT} (embedder={embedder}) ...")
    log_fp = _logs(logs).open_append("rag-sidecar")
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


def _auto_index(index_path: Path, logs: AgentLogsRepo | None = None) -> None:
    """Kick off background re-index of index_path using the configured embedder.

    Uses the same embedder as the sidecar/coordinator (rag_embedder()) so indexed
    documents and query embeddings share one vector space.
    """
    brewctl = REPO / "ccc_scripts" / "brewctl"
    log_fp = _logs(logs).open_append("rag-autoindex")
    cmd = [sys.executable, str(brewctl), "rag", "index", str(index_path),
           "--embedder", rag_embedder()]
    proc = subprocess.Popen(
        cmd, cwd=REPO, env=os.environ.copy(),
        stdout=log_fp, stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    print(f"  auto-index pid={proc.pid} indexing {index_path} → logs/rag-autoindex.log")


def run_up(no_rag: bool = False, no_index: bool = False, index_path: Path | None = None,
           logs: AgentLogsRepo | None = None) -> int:
    print("=" * 60)
    print("COFISWARM up" + (" (no-rag)" if no_rag else ""))
    logs = _logs(logs)  # one repository for every service this run starts
    _load_project_env()
    if index_path is not None and not no_index and not no_rag:
        # Local import: the rag package pulls in asyncpg, which `down` and
        # `shutdown` must not need. Checked after the env load because
        # matrix-env.local.sh may set the flag.
        from orchestration.rag.store_types import file_ingest_allowed
        if not file_ingest_allowed():
            msg = (f"--index-path {index_path} needs RAG_ALLOW_FILE_INGEST=1 "
                   "(the RAG store is history-only by default); nothing was started")
            logger.error(msg)
            print(f"ERROR: {msg}", file=sys.stderr)
            return 2
    if not no_rag:
        rc = _pgvector_up()
        if rc != 0:
            return rc
        # Before the sidecar: the sidecar's first act is to construct its
        # embedder, and LlamaEmbedder's first embed() call would fail against a
        # port nothing is listening on yet.
        rc = _embed_server_up(logs=logs)
        if rc != 0:
            return rc
        rc = _sidecar_up(logs=logs)
        if rc != 0:
            return rc
        # History-only by default: the RAG is fed live via /ingest-agent
        # (keyed agent://…) and the sessions backfill. We do NOT crawl the
        # repo for source files unless a directory is explicitly requested
        # via --index-path, so application code never leaks into the store.
        if not no_index and index_path is not None:
            print(f"Auto-indexing {index_path} in background ...")
            _auto_index(index_path, logs=logs)
        else:
            print("Skipping filesystem auto-index (session/chat history only); "
                  "pass --index-path DIR to index a directory.")
    return run_launch(logs=logs)


def _sidecar_down() -> None:
    pids = owned_pids_on_port(SIDECAR_PORT)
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
