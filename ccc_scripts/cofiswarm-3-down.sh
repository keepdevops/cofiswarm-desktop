#!/usr/bin/env bash
# Run from this script's own directory so the relative ./brewctl and
# ./cofiswarm-check-conda.sh calls resolve regardless of the caller's cwd.
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

./cofiswarm-check-conda.sh || {
    echo "Aborting."
    exit 1
}

./brewctl down

# pgvector runs in Docker on both platforms, but the daemon may be absent
# (Docker Desktop not installed on macOS, no engine on a headless Linux box).
# Skipping loudly beats `docker: command not found` noise on every shutdown.
if command -v docker >/dev/null 2>&1; then
    docker stop matrix-pgvector 2>/dev/null || true
    sleep 2
    docker rm matrix-pgvector 2>/dev/null || true
else
    echo "docker not found — leaving pgvector container untouched"
fi

./brewctl check
echo "----------------------"



