#!/usr/bin/env bash
# cofiswarm-2-launch.sh - Clean raw launch (updated with your real binaries)

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

# Environment check
./cofiswarm-check-conda.sh || {
    echo "Aborting."
    exit 1
}

echo "============================================================
SWARM MATRIX up (raw)
============================================================"

# 1. Docker check + pgvector
if ! docker info >/dev/null 2>&1; then
    echo "ERROR: Docker daemon not running. Start Docker Desktop first."
    exit 1
fi

echo "Starting pgvector ..."
if ! docker ps | grep -q matrix-pgvector; then
    docker run -d --name matrix-pgvector \
        -p 5433:5432 \
        -e POSTGRES_USER=matrix \
        -e POSTGRES_PASSWORD=matrix \
        -e POSTGRES_DB=matrix_rag \
        --restart unless-stopped \
        pgvector/pgvector:pg16
    echo "pgvector container started."
else
    echo "pgvector already running."
fi

echo "pgvector is starting. RAG_DSN=postgresql://matrix:matrix@127.0.0.1:5433/matrix_rag"
sleep 4

# 2. RAG ingest sidecar
echo "Starting RAG ingest sidecar on :8001 (embedder=mlx) ..."
# Try common patterns from your project
if [ -f "$PWD/coordinator" ]; then
    # Some projects embed sidecar in coordinator; try this first
    echo "Note: Coordinator binary may handle sidecar functionality."
else
    python -m orchestration.mlx_coordinator.sidecar --port 8001 --embedder mlx & 
    SIDEKAR_PID=$!
    echo "  sidecar pid=$SIDEKAR_PID (python)"
fi
sleep 3

echo "Skipping filesystem auto-index (session/chat history only)."

echo "============================================================
SWARM MATRIX starting
============================================================"

export ROOT="${ROOT:-/Users/caribou/cofiswarmdev}"
export MATRIX_LLAMA_SERVER="${MATRIX_LLAMA_SERVER:-/Users/Shared/llama/llama.cpp-master/build/bin/llama-server}"

echo "ROOT = $ROOT"
echo "Binary dir: $ROOT"

cd "$ROOT" || exit 1

# 3. Start the real services using your compiled binaries
echo "Starting proxy and coordinator binaries..."

# Proxy (frontend server on 3000)
./proxy &

# Coordinator (main brain)
./coordinator --rag-dsn "postgresql://matrix:matrix@127.0.0.1:5433/matrix_rag" &

echo "=================================================="
echo "All services launched!"
echo "Frontend should be at: http://localhost:3000"
echo ""
echo "Monitor processes:"
echo "   ps aux | grep -E 'proxy|coordinator|sidecar|llama'"
echo "   docker ps"
echo "=================================================="
