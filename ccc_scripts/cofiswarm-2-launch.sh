#!/usr/bin/env bash
# Run from this script's own directory so the relative ./brewctl and
# ./cofiswarm-check-conda.sh calls resolve regardless of the caller's cwd.
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

./cofiswarm-check-conda.sh || {
    echo "Aborting."
    exit 1
}

# Point the proxy at the freshly-built llama-server. The path differs per OS,
# so pick it from `uname -s` rather than hardcoding the macOS one:
#
#   Darwin — /Users/Shared/llama/llama-server (Apr 2026) has a dangling @rpath
#            to llama.cpp/build/bin/libmtmd.0.dylib and crashes on load. The
#            build under llama.cpp-master ships its dylibs alongside the binary,
#            so it loads cleanly.
#   Linux  — install-linux-tree.sh builds llama.cpp under MATRIX_PREFIX
#            (default /opt/matrix) and writes the same path into the profile.
#
# An existing MATRIX_LLAMA_SERVER always wins; so does matrix-env.local.sh,
# which brewctl sources later and which is where a non-default build belongs.
case "$(uname -s)" in
    Darwin) _default_llama=/Users/Shared/llama/llama.cpp-master/build/bin/llama-server ;;
    Linux)  _default_llama="${MATRIX_PREFIX:-/opt/matrix}/llama.cpp/build/bin/llama-server" ;;
    *)      echo "Unsupported OS: $(uname -s) (need Darwin or Linux)"; exit 1 ;;
esac
export MATRIX_LLAMA_SERVER="${MATRIX_LLAMA_SERVER:-$_default_llama}"
unset _default_llama

# Missing binary is a warning, not a hard stop: matrix-env.local.sh may still
# redirect it, and only the model-serving agents need it — the UI/proxy come up
# either way. Silence here would surface later as an opaque spawn failure.
[ -x "$MATRIX_LLAMA_SERVER" ] || \
    echo "WARNING: llama-server not executable at $MATRIX_LLAMA_SERVER — set MATRIX_LLAMA_SERVER or edit matrix-env.local.sh"

# History-only RAG: feed the store solely via live /ingest-agent (agent://…)
# and the sessions backfill. --no-index keeps the repo from being crawled, so
# application source files never leak into the vector store. To deliberately
# index a directory, run `./brewctl up --index-path DIR` by hand instead.
./brewctl up --no-index
