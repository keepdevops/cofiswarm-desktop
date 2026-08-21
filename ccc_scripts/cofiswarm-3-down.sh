#!/usr/bin/env bash
# Run from this script's own directory so the relative ./brewctl and
# ./cofiswarm-check-conda.sh calls resolve regardless of the caller's cwd.
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

./cofiswarm-check-conda.sh || {
    echo "Aborting."
    exit 1
}

# pgvector runs in Docker on both platforms, but the daemon may be absent
# (Docker Desktop not installed on macOS, no engine on a headless Linux box).
# Skipping loudly beats a FATAL from the compose wrapper on every shutdown.
# One `docker info` covers both "binary not installed" and "daemon not running".
#
# --full routes the teardown through brewctl -> rag-docker-compose.sh down,
# which stops AND removes the container while keeping the data volume. This
# used to be a second `docker stop`/`docker rm` here, duplicating work brewctl
# already knows how to do — and leaving plain `brewctl down` to report
# "pgvector left running" about a container this script had just removed.
if docker info >/dev/null 2>&1; then
    ./brewctl down --full
else
    echo "docker unavailable — leaving pgvector container untouched"
    ./brewctl down
fi

# --- Cleanup: reap straggler model servers ---
# `brewctl down` kills all matched workers, but setsid-daemonized llama/mlx
# servers reparent to init and can outlive the pattern match — leaving multi-GB
# model weights resident (the orphaned-server RAM leak). Sweep by name so a
# shutdown always leaves zero model servers behind. Logged loudly, never silent.
echo "Cleanup: sweeping straggler model servers..."
stragglers=$(pgrep -f 'llama-server|mlx_lm|mlx-lm|vllm.entrypoints|VLLM::' 2>/dev/null || true)
if [ -n "$stragglers" ]; then
    echo "  killing stragglers: $stragglers"
    echo "$stragglers" | xargs kill 2>/dev/null || true
    sleep 2
    survivors=$(pgrep -f 'llama-server|mlx_lm|mlx-lm|vllm.entrypoints|VLLM::' 2>/dev/null || true)
    if [ -n "$survivors" ]; then
        echo "  force-killing survivors: $survivors"
        echo "$survivors" | xargs kill -9 2>/dev/null || true
    fi
else
    echo "  no straggler model servers found."
fi


./brewctl check
echo "----------------------"



