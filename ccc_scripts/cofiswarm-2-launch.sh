#!/usr/bin/env bash
# Run from this script's own directory so the relative ./brewctl and
# ./cofiswarm-check-conda.sh calls resolve regardless of the caller's cwd.
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

# --profile NAME selects an agent roster from ccc_config/rosters/NAME/ and
# installs it as swarm-config.json before bring-up. One GPU cannot hold every
# model at once, so which models are resident is a launch-time choice.
# Unrecognised flags are forwarded to brewctl, so `--index-path DIR` etc. still
# work. Parsed before the conda check so --help/--list-profiles always answer.
PROFILE=""
ENGINE=""
BREW_ARGS=()
ENGINE_CHOICES="llama|vllm"
[ "$(uname -s)" = Darwin ] && ENGINE_CHOICES="llama|vllm|mlx"
while [ $# -gt 0 ]; do
    case "$1" in
        --profile)   shift; PROFILE="${1:?--profile needs a roster name}" ;;
        --profile=*) PROFILE="${1#*=}" ;;
        --engine)    shift; ENGINE="${1:?--engine needs ${ENGINE_CHOICES}}" ;;
        --engine=*)  ENGINE="${1#*=}" ;;
        --list-profiles) exec python3 ./build_swarm_config.py --list ;;
        -h|--help)
            echo "usage: cofiswarm-2-launch.sh [--engine ${ENGINE_CHOICES}]"
            echo "                             [--profile NAME] [brewctl args...]"
            echo "       cofiswarm-2-launch.sh --list-profiles"
            echo
            echo "--engine picks the stack-wide inference engine and sticks; the"
            echo "engines cannot share one GPU, so this is a whole-stack choice."
            echo "--profile picks an exact roster (and therefore its engine)."
            echo "With neither, the recorded default is used; with no default,"
            echo "swarm-config.json is left exactly as it is."
            echo "mlx is Apple Silicon only and is not offered on Linux."
            exit 0 ;;
        *) BREW_ARGS+=("$1") ;;
    esac
    shift
done

if [ -n "$PROFILE" ] && [ -n "$ENGINE" ]; then
    echo "Pass --profile or --engine, not both: a profile already fixes its engine."
    exit 2
fi

if [ "$ENGINE" = mlx ] && [ "$(uname -s)" != Darwin ]; then
    echo "mlx is Apple Silicon only — not an option on Linux."
    exit 2
fi

./cofiswarm-check-conda.sh || {
    echo "Aborting."
    exit 1
}

# vLLM only; llama-server and mlx ignore it, so it is safe to export always and
# it also covers rosters that mix a vllm agent into an otherwise-llama profile.
#
# FlashInfer JIT-compiles its top-k/top-p sampling kernel at engine start using
# whatever nvcc is on PATH. When the system CUDA toolkit is older than the one
# torch was built against, that compile fails on FlashInfer's bundled CCCL
# headers (cub::BlockAdjacentDifference has no FlagHeads in CUB 3.x) and the
# engine dies with "EngineCore failed to start" — which reads like an OOM but
# is not. PyTorch-native sampling is correct and costs nothing at temperature 0.
# Unset it once the toolkit matches torch's CUDA major version.
export VLLM_USE_FLASHINFER_SAMPLER="${VLLM_USE_FLASHINFER_SAMPLER:-0}"

# Activation rewrites swarm-config.json's agents[] and preserves its saved
# modes/presets. A failure here must stop the launch: coming up on the previous
# roster while reporting the requested one is worse than not starting.
if [ -n "$ENGINE" ]; then
    python3 ./build_swarm_config.py --engine "$ENGINE" || {
        echo "Engine '$ENGINE' could not be selected — not starting."
        exit 1
    }
elif [ -n "$PROFILE" ]; then
    python3 ./build_swarm_config.py --profile "$PROFILE" --activate || {
        echo "Roster profile '$PROFILE' failed to build — not starting."
        exit 1
    }
elif [ -s ../ccc_config/rosters/.default ]; then
    # A recorded default profile is installed on every bare launch, so the
    # roster the stack boots with always matches what --list reports. With no
    # default recorded, swarm-config.json is left untouched (original behaviour).
    python3 ./build_swarm_config.py --activate || {
        echo "Default roster profile failed to build — not starting."
        exit 1
    }
fi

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
./brewctl up --no-index ${BREW_ARGS[@]+"${BREW_ARGS[@]}"}
