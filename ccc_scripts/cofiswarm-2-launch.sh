#!/usr/bin/env bash
# Run from this script's own directory so the relative ./brewctl and
# ./cofiswarm-check-conda.sh calls resolve regardless of the caller's cwd.
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

./cofiswarm-check-conda.sh || {
    echo "Aborting."
    exit 1
}

# Point the proxy at llama-server. default_llama_server (llama-bin.sh) is the
# one per-OS path: Darwin uses the cpp-master build (the short llama-server
# binary has a dangling @rpath), Linux uses $MATRIX_PREFIX/llama.cpp/... which
# install-linux-tree.sh writes. An existing MATRIX_LLAMA_SERVER always wins;
# so does matrix-env.local.sh, which brewctl sources later.
# shellcheck source=llama-bin.sh
. "$(dirname "${BASH_SOURCE[0]}")/llama-bin.sh"
case "$(uname -s)" in
    Darwin|Linux) ;;
    *) echo "Unsupported OS: $(uname -s) (need Darwin or Linux)"; exit 1 ;;
esac
export MATRIX_LLAMA_SERVER="$(default_llama_server)"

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
