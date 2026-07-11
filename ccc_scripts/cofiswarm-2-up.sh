#!/usr/bin/env bash
# cofiswarm-2-launch.sh - Launch without brewctl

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

# 1. Start pgvector
echo "Starting pgvector ..."
if ! docker ps | grep -q matrix-pgvector; then
    docker run -d --name matrix-pgvector \
        -p 5433:5432 \
        -e POSTGRES_USER=matrix \
        -e POSTGRES_PASSWORD=matrix \
        -e POSTGRES_DB=matrix_rag \
        pgvector/pgvector:pg16
    echo "pgvector container started."
else
    echo "pgvector already running."
fi

echo "pgvector is starting. RAG_DSN=postgresql://matrix:matrix@127.0.0.1:5433/matrix_rag"
sleep 3

# 2. Start RAG ingest sidecar
echo "Starting RAG ingest sidecar on :8001 (embedder=mlx) ..."
# TODO: Replace with the exact command if different
python -m orchestration.mlx_coordinator.sidecar --port 8001 --embedder mlx &
SIDEKAR_PID=$!
echo "  sidecar pid=$SIDEKAR_PID ready"
sleep 2

echo "Skipping filesystem auto-index (session/chat history only)."

echo "============================================================
SWARM MATRIX starting
============================================================"

export ROOT="${ROOT:-/Users/caribou/cofiswarmdev}"
export MATRIX_LLAMA_SERVER="${MATRIX_LLAMA_SERVER:-/Users/Shared/llama/llama.cpp-master/build/bin/llama-server}"

echo "ROOT = $ROOT"
echo "Binary dir: $ROOT"

cd "$ROOT" || exit 1

# 3. Start main services (adjust these if the exact commands differ)
echo "Starting proxy and coordinator..."

# Proxy (usually Node.js)
npm start &   # or "node proxy.js", "yarn start", etc.

# Coordinator (Python)
python -m matrix-project.coordinator \
    --rag-dsn "postgresql://matrix:matrix@127.0.0.1:5433/matrix_rag" \
    & 

echo "Services launched in background."
echo "Monitor with: ps aux | grep -E 'npm|python|llama'"
