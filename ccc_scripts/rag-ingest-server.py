#!/usr/bin/env python3
"""Launcher for the RAG ingest sidecar.

Defaults: listens on 127.0.0.1:8001; embedder mlx on macOS, llama on Linux
(hash only when asked for, for tests). Override via env:
    RAG_INGEST_HOST, RAG_INGEST_PORT, RAG_INGEST_EMBEDDER (hash|mlx|llama)
    RAG_INGEST_MAX_BYTES (default 25 MiB)
    RAG_DSN (shared with the C++ coordinator and brewctl)

Run (brewctl up and cofiswarm-desktop start it; by hand, in vllm-env):
    python ccc_scripts/rag-ingest-server.py --embedder mlx   # llama on Linux
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Repo: <root>/COMPUTE/orchestration. Installed dist/python: <root>/orchestration.
PKG_PARENT = next((p for p in (ROOT / "COMPUTE", ROOT) if (p / "orchestration").is_dir()), None)
if PKG_PARENT is None:
    print(f"rag-ingest: no orchestration package under {ROOT}/COMPUTE or {ROOT}", file=sys.stderr)
    sys.exit(1)
sys.path.insert(0, str(PKG_PARENT))
# cari_store: <root>/DATA in the repo; dist/python holds it beside orchestration.
if (ROOT / "DATA" / "cari_store").is_dir():
    sys.path.insert(0, str(ROOT / "DATA"))

from orchestration.rag.service import main  # noqa: E402

if __name__ == "__main__":
    main()
