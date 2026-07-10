#!/bin/bash
# Run from this script's own directory so the relative ./brewctl and
# ./cofiswarm-check-conda.sh calls resolve regardless of the caller's cwd.
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

./cofiswarm-check-conda.sh || {
    echo "Aborting."
    exit 1
}




./brewctl down

# --- Cleanup: reap straggler model servers ---
# `brewctl down` kills all matched workers, but setsid-daemonized llama/mlx
# servers reparent to init and can outlive the pattern match — leaving multi-GB
# model weights resident (the orphaned-server RAM leak). Sweep by name so a
# shutdown always leaves zero model servers behind. Logged loudly, never silent.
echo "Cleanup: sweeping straggler model servers..."
stragglers=$(pgrep -f 'llama-server|mlx_lm|mlx-lm' 2>/dev/null || true)
if [ -n "$stragglers" ]; then
    echo "  killing stragglers: $stragglers"
    echo "$stragglers" | xargs kill 2>/dev/null || true
    sleep 2
    survivors=$(pgrep -f 'llama-server|mlx_lm|mlx-lm' 2>/dev/null || true)
    if [ -n "$survivors" ]; then
        echo "  force-killing survivors: $survivors"
        echo "$survivors" | xargs kill -9 2>/dev/null || true
    fi
else
    echo "  no straggler model servers found."
fi

docker stop matrix-pgvector 2>/dev/null || true
sleep 2
docker rm matrix-pgvector 2>/dev/null || true

./brewctl check
echo "----------------------"



