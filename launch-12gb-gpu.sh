#!/usr/bin/env bash
set -euo pipefail
# Thin wrapper: the real implementation lives in ccc_scripts/ alongside the
# cofiswarm-2-launch.sh / cofiswarm-3-down.sh it calls. A standalone copy at
# repo root referenced those by relative path and failed ("No such file or
# directory") since they only exist under ccc_scripts/. Delegate instead.
exec "$(cd "$(dirname "$0")" && pwd)/ccc_scripts/launch-12gb-gpu.sh" "$@"
