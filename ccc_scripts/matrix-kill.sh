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

# pkill -f matches the full command line as an ERE on both platforms. Every
# pattern below is anchored on something only this stack's processes carry —
# bare names ("mlx_lm", "npm start") also killed MLX servers other tools started, a
# user's own mlx_lm run, and any npm start on the machine. Same rules as
# lifecycle/_owned.py and cpp_core/src/proxy_reap.h.
_ere() { printf '%s' "$1" | sed 's/[][\.^$|?*+(){}]/\\&/g'; }
REPO_RE="$(_ere "$REPO")"
BIN_RE="$(_ere "${BIN_DIR%/}")"
SLOTS_DIR="${MATRIX_SLOTS_DIR:-/tmp/matrix-slots}"
SLOTS_RE="$(_ere "$SLOTS_DIR")"

# The proxy/coordinator are spawned as <bin_dir>/proxy (see lifecycle/launch.py).
pkill -f "${BIN_RE}/(proxy|coordinator)" 2>/dev/null || true
# llama-server: ours carry --slot-save-path <MATRIX_SLOTS_DIR>. A bare pattern
# also killed llama-servers this stack never started (embedding servers, other
# launchers'). `( |$)` stops the match at the directory.
pkill -f -- "llama-server.*--slot-save-path ${SLOTS_RE}( |\$)" 2>/dev/null || true
# mlx_lm.server / vLLM: the proxy starts them as python -X matrix_owner=<slots>.
pkill -f -- "-X matrix_owner=${SLOTS_RE}( |\$)" 2>/dev/null || true
pkill -f "orchestration\.mlx_coordinator\.sidecar|orchestration\.files\.service" 2>/dev/null || true

# `npm start` names no path on its command line: it is ours if it runs in REPO.
_cwd() {
    if [ -e "/proc/$1/cwd" ]; then readlink "/proc/$1/cwd"
    else lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'; fi
}
for pid in $(pgrep -f "npm.*start" 2>/dev/null); do
    case "$(_cwd "$pid")" in
        "$REPO"|"$REPO"/*) kill "$pid" 2>/dev/null || echo "  ! could not kill npm start $pid" >&2 ;;
        *) echo "  ! npm start pid $pid is not ours — leaving it" >&2 ;;
    esac
done

# Free every port the stack binds, honouring the same overrides the launchers
# read (defaults: 3000 UI, 3002 proxy, 3003 orchestrate sidecar, 8000
# coordinator, 8001 RAG ingest, 8002 files sidecar).
PORTS=("${MATRIX_UI_PORT:-3000}" "${MATRIX_PROXY_PORT:-3002}" "${ORCH_SIDECAR_PORT:-3003}"
       "${MATRIX_COORDINATOR_PORT:-8000}" "${RAG_INGEST_PORT:-8001}" "${FILES_SIDECAR_PORT:-8002}")

# Only LISTENING pids, and only ours. A bare `lsof -ti :PORT` also returns
# clients connected to the port (a browser tab on the UI), and whatever owns a
# port may not be ours at all — Docker Desktop holds the ports its containers
# publish. Same ownership rule as lifecycle/_owned.py.
_owned() {
    local cmd
    cmd="$(ps -o command= -p "$1" 2>/dev/null)" || return 1
    case "$cmd" in
        *"$REPO/"*|*"${BIN_DIR%/}/"*) return 0 ;;
        *orchestration.mlx_coordinator.sidecar*|*orchestration.files.service*|*rag-ingest-server.py*) return 0 ;;
    esac
    printf '%s\n' "$cmd" | grep -Eq -- "llama-server.*--slot-save-path ${SLOTS_RE}( |\$)|-X matrix_owner=${SLOTS_RE}( |\$)"
}

# lsof is on macOS by default but optional on a minimal Linux install; ss
# (iproute2) is the usual Linux fallback, fuser the last resort (it cannot tell
# listeners from clients, so the ownership check carries it).
_listeners() {
    if command -v lsof >/dev/null 2>&1; then
        lsof -nP -t -iTCP:"$1" -sTCP:LISTEN 2>/dev/null
    elif command -v ss >/dev/null 2>&1; then
        ss -Htlnp "sport = :$1" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u
    elif command -v fuser >/dev/null 2>&1; then
        fuser -n tcp "$1" 2>/dev/null
    else
        echo "WARNING: no lsof, ss or fuser — port $1 left to the pkill sweep above" >&2
    fi
}

for port in "${PORTS[@]}"; do
    for pid in $(_listeners "$port"); do
        if _owned "$pid"; then
            echo "  port $port held by $pid; killing"
            kill -9 "$pid" 2>/dev/null || echo "  ! could not kill $pid on port $port" >&2
        else
            echo "  ! port $port held by $pid, not ours — leaving it: $(ps -o command= -p "$pid" 2>/dev/null)" >&2
        fi
    done
done

echo "kill sweep complete ($(uname -s))"
