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
BIN_DIR="${MATRIX_BIN_DIR:-$REPO/dist/bin}"   # shipped layout; see launch.py

# pkill -f matches the full command line as an ERE on both platforms. The
# proxy/coordinator are spawned as <bin_dir>/proxy (see lifecycle/launch.py),
# so anchor on this repo's path rather than a bare "proxy" that would also
# match unrelated user processes.
pkill -f "npm start" 2>/dev/null || true
pkill -f "serve.*3000" 2>/dev/null || true
pkill -f "${BIN_DIR%/}/(proxy|coordinator)" 2>/dev/null || true
# llama-server: only OURS. A bare "llama-server" pattern also killed the Go
# lineage's nomic embed server on :8090 (launchd com.cofiswarm.host-rag) and the
# Go launcher's servers. Ours carry --slot-save-path <MATRIX_SLOTS_DIR>, the same
# marker the proxy's Shutdown matches (cpp_core/src/proxy_reap.h).
SLOTS_DIR="${MATRIX_SLOTS_DIR:-/tmp/matrix-slots}"
SLOTS_RE="$(printf '%s' "$SLOTS_DIR" | sed 's/[][\.^$|?*+(){}]/\\&/g')"
pkill -f -- "llama-server.*--slot-save-path ${SLOTS_RE}( |\$)" 2>/dev/null || true
pkill -f "llama_server|mlx_lm|mlx-lm" 2>/dev/null || true
pkill -f "orchestration.mlx_coordinator.sidecar|orchestration.files.service|zmq_broker" 2>/dev/null || true

# Free every port the stack binds: 3000 UI, 3002 proxy, 3003 orchestrate
# sidecar, 8000 coordinator, 8001 RAG ingest, 8002 files sidecar,
# 5560/5561 ZMQ XSUB/XPUB.
PORTS=(3000 3002 3003 8000 8001 8002 5560 5561)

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
