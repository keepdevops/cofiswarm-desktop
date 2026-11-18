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
# shellcheck source=stack-ports.sh
. "$(dirname "${BASH_SOURCE[0]}")/stack-ports.sh"

# pkill -f matches the full command line as an ERE on both platforms. Every
# pattern below is anchored on something only this stack's processes carry —
# bare names ("llama-server", "mlx_lm", "npm start") also killed servers other
# tools started, a user's own mlx_lm run, and any npm start on the machine.
# Same rules as lifecycle/_owned.py and cpp_core/src/proxy_reap.h.
# reap.SERVER_PATTERNS also names llama_cpp.server (nothing here starts it) and
# vllm.entrypoints (the API server carries the owner marker below).
_ere() { printf '%s' "$1" | sed 's/[][\.^$|?*+(){}]/\\&/g'; }
REPO_RE="$(_ere "$REPO")"
BIN_RE="$(_ere "${BIN_DIR%/}")"
SLOTS_DIR="$(default_slots_dir)"
SLOTS_RE="$(_ere "$SLOTS_DIR")"
LLAMA_RE="$(apply_slots_pattern "$OWNED_LLAMA_PATTERN" "$SLOTS_RE")"
MARKER_RE="$(apply_slots_pattern "$OWNED_MARKER_PATTERN" "$SLOTS_RE")"
# The RAG embedding server carries its own marker (<slots>/embed) so the proxy's
# sweeps leave it alone; this blunt instrument stops it too.
EMBED_RE="$(apply_slots_pattern "$OWNED_EMBED_PATTERN" "$SLOTS_RE")"

# The proxy/coordinator are spawned as <bin_dir>/proxy (see lifecycle/launch.py).
pkill -f "${BIN_RE}/(proxy|coordinator)" 2>/dev/null || true
# llama-server and Python servers: patterns from stack-defaults.sh.
# The marker covers mlx_lm and vllm.entrypoints this stack spawned.
pkill -f -- "$LLAMA_RE" 2>/dev/null || true
pkill -f -- "$MARKER_RE" 2>/dev/null || true
pkill -f -- "$EMBED_RE" 2>/dev/null || true
# The vLLM engine worker retitles itself VLLM::EngineCore and drops the marker
# while holding the GPU. The title is unique to that worker.
pkill -f 'VLLM::' 2>/dev/null || true
# Both sidecar spellings: the package was mlx_coordinator until the rename.
pkill -f "orchestration\.(orchestrate|mlx_coordinator)\.sidecar|orchestration\.files\.service" 2>/dev/null || true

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

# Free every port the stack binds. Defaults live in stack-ports.sh.
PORTS=()
while IFS= read -r _port; do PORTS+=("$_port"); done < <(stack_ports)
unset _port

# Only LISTENING pids, and only ours. A bare `lsof -ti :PORT` also returns
# clients connected to the port (a browser tab on the UI), and whatever owns a
# port may not be ours at all — Docker Desktop holds the ports its containers
# publish. Same ownership rule as lifecycle/_owned.py.
_owned() {
    local cmd
    cmd="$(ps -o command= -p "$1" 2>/dev/null)" || return 1
    case "$cmd" in
        *"$REPO/"*|*"${BIN_DIR%/}/"*) return 0 ;;
        *orchestration.orchestrate.sidecar*|*orchestration.mlx_coordinator.sidecar*|*orchestration.files.service*|*rag-ingest-server.py*|*VLLM::*) return 0 ;;
    esac
    printf '%s\n' "$cmd" | grep -Eq -- "${LLAMA_RE}|${MARKER_RE}|${EMBED_RE}"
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
