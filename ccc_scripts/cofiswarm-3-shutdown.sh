#!/usr/bin/env bash
# cofiswarm-3-down.sh - Full raw shutdown

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

echo "============================================================
MATRIX SWARM FULL SHUTDOWN (raw)
============================================================"

# Kill binaries
pkill -9 -f "./proxy" 2>/dev/null || true
pkill -9 -f "./coordinator" 2>/dev/null || true
pkill -9 -f "proxy" 2>/dev/null || true
pkill -9 -f "coordinator" 2>/dev/null || true

# Other common processes
pkill -9 -f "llama-server" 2>/dev/null || true
pkill -9 -f "sidecar" 2>/dev/null || true
pkill -9 -f "orchestration" 2>/dev/null || true

# Ports
for port in 3000 8001 5433; do
    lsof -ti:$port | xargs kill -9 2>/dev/null || true
done

# Docker
docker stop matrix-pgvector 2>/dev/null || true
docker rm -f matrix-pgvector 2>/dev/null || true

echo "Shutdown complete."
echo "Verification:"
ps aux | grep -E 'proxy|coordinator|llama|sidecar' | grep -v grep || echo "  No processes found."
docker ps | grep matrix-pgvector || echo "  pgvector stopped."
