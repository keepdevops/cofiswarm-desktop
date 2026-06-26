#!/usr/bin/env python3
"""Launcher for the session file workspace sidecar.

Defaults: listens on 127.0.0.1:8002. Override via env:
    FILES_SIDECAR_HOST, FILES_SIDECAR_PORT
    COFISWARM_SESSIONS_DIR (default ~/.cofiswarm/sessions)
    FILES_MAX_BYTES (default 8 MiB per file)

Run:
    conda activate mlx-env
    python ccc_scripts/files-server.py
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "ccc_inf"))

from orchestration.files.service import main  # noqa: E402

if __name__ == "__main__":
    main()
