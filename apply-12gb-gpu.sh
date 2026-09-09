#!/usr/bin/env bash
set -euo pipefail
# Thin wrapper: the real implementation lives in ccc_scripts/, whose relative
# path math assumes it runs from there. A standalone copy at repo root did the
# same "$(dirname "$0")/.." math one directory too high and silently wrote
# swarm-config.json outside the repo. Delegate instead of duplicating.
exec "$(cd "$(dirname "$0")" && pwd)/ccc_scripts/apply-12gb-gpu.sh" "$@"
