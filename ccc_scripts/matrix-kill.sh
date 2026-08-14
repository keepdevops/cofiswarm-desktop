#!/usr/bin/env bash
# Emergency kill for the Matrix Swarm stack — macOS and Linux.
#
# This is the blunt instrument for when `brewctl down` cannot run (broken conda
# env, half-built binaries, a wedged coordinator). The supported path is:
#
#     ./cofiswarm-3-down.sh      # or: ./brewctl down
#
# Everything here is best-effort: no failure aborts the sweep, because the
# whole point is to get the ports back.
set -u

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN_DIR="${MATRIX_BIN_DIR:-$REPO}"

# pkill -f matches the full command line as an ERE on both platforms. The
# proxy/coordinator are spawned as <bin_dir>/proxy (see lifecycle/launch.py),
# so anchor on this repo's path rather than a bare "proxy" that would also
# match unrelated user processes.
pkill -f "npm start" 2>/dev/null || true
pkill -f "serve.*3000" 2>/dev/null || true
pkill -f "${BIN_DIR%/}/(proxy|coordinator)" 2>/dev/null || true
# Every engine that can hold model weights. This list must stay in step with
# lifecycle/reap.py SERVER_PATTERNS — test_kill_sweep_parity.py enforces it.
# It is duplicated rather than derived on purpose: this script is the fallback
# for when the conda env is broken, so it must not need Python to run.
#
# vLLM needs BOTH spellings. Its engine worker rewrites its process title to
# "VLLM::EngineCore", so its command line contains no trace of
# "vllm.entrypoints" — the weights live in that retitled process, not in the API
# server. Killing only the API server leaves the whole card allocated to an
# orphan and the next launch cannot allocate. That is exactly what this file
# missed until Aug 2026, while reap.py and shutdown.py already covered it.
pkill -f "llama-server|llama_server|llama_cpp.server|mlx_lm|mlx-lm|vllm.entrypoints|VLLM::" 2>/dev/null || true
# Both spellings of the orchestrate sidecar: the package was
# orchestration.mlx_coordinator until it was renamed to match what it is (no mlx
# dependency). pkill matches argv, not the file on disk, so a stack started
# before the rename still answers only to the old string.
pkill -f "orchestration.(orchestrate|mlx_coordinator).sidecar|orchestration.files.service|zmq_broker" 2>/dev/null || true

# Free every port the stack binds: 3000 UI, 3002 proxy, 3003 orchestrate
# sidecar, 8000 coordinator, 8001 RAG ingest, 8002 files sidecar,
# 8090 RAG embedding server, 5560/5561 ZMQ XSUB/XPUB.
#
# 8090 honours RAG_EMBED_PORT the same way lifecycle/full.py does — the embedder
# is a llama-server, so the pkill above usually gets it, but not when the
# operator points MATRIX_LLAMA_SERVER at a differently-named binary.
PORTS=(3000 3002 3003 8000 8001 8002 "${RAG_EMBED_PORT:-8090}" 5560 5561)

# fuser is Linux-only (macOS does not ship it); lsof is on macOS by default but
# optional on a minimal Linux install. Pick whichever exists, once, up front.
if command -v lsof >/dev/null 2>&1; then
    _killer=lsof
elif command -v fuser >/dev/null 2>&1; then
    _killer=fuser
else
    _killer=none
    echo "WARNING: neither lsof nor fuser found — ports left to the pkill sweep above" >&2
fi

for port in "${PORTS[@]}"; do
    case "$_killer" in
        lsof)
            pids="$(lsof -ti ":${port}" 2>/dev/null || true)"
            [ -n "$pids" ] && { echo "  port $port held by $pids; killing"; kill -9 $pids 2>/dev/null || true; }
            ;;
        fuser)
            fuser -k "${port}/tcp" 2>/dev/null || true
            ;;
    esac
done

echo "kill sweep complete ($(uname -s))"
