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

./brewctl check
echo "----------------------"



