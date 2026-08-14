# Project environment for the Swarm Matrix stack.
#
# Sourced (with `set -a`) by orchestration/lifecycle/launch.py on every
# `brewctl up` / `brewctl launch`, so these exports are inherited by the
# coordinator and proxy without polluting your global shell profile.

# Per-agent wall-clock budget for the cascade/flat parallel broadcast, in
# seconds. When an agent exceeds it the coordinator cancels that stream, keeps
# its partial output, and releases the synthesis barrier so a slow/runaway
# proposer can't stall the whole run. 0 disables the cap (built-in default 90).
export MATRIX_CASCADE_AGENT_DEADLINE_SECS=180

# Bind host for the coordinator and proxy listeners.
#
# Loopback by default. Neither service has any authentication in front of it —
# /api/configure will spawn processes and /api/shutdown will kill them for
# anyone who can reach the port — so binding every interface is opt-in, not the
# default. This used to be 0.0.0.0, gated only by the license type (server →
# 0.0.0.0, desktop → loopback); with the license gate removed nothing else
# constrains reachability, so the safe value has to be the default.
#
# To expose the stack on the LAN, override it in matrix-env.local.sh (gitignored,
# machine-specific) and put authentication or a firewall in front of it:
#   export MATRIX_BIND_HOST=0.0.0.0
export MATRIX_BIND_HOST=127.0.0.1

# Sprint 60: route the coordinator's token fan-out through the ZeroMQ
# Subject→Observer bus (publisher seam + synthesis reducer). When truthy,
# brewctl launch also starts the zmq_broker daemon (XSUB:5560 / XPUB:5561) and
# the coordinator publishes every write_event frame onto the bus. Unset or 0 →
# the coordinator stays pure HTTP/SSE. See docs/OBSERVER-ZMQ-SIGNOFF.md.
export MATRIX_ZMQ_BUS=1

# Default llama-server path, resolved from `uname -s`.
#
# cofiswarm-2-launch.sh has always pinned this before calling brewctl, but
# `brewctl up --engine llama` is now a supported entry point on its own, and
# without a value the proxy falls back to /usr/local/bin/llama-server — a path
# that exists on neither supported OS layout, surfacing much later as an opaque
# spawn failure. Keeping the per-OS answer here means every entry point agrees.
#
#   Darwin — /Users/Shared/llama/llama-server (Apr 2026) has a dangling @rpath
#            to llama.cpp/build/bin/libmtmd.0.dylib and crashes on load; the
#            llama.cpp-master build ships its dylibs alongside the binary.
#   Linux  — install-linux-tree.sh builds llama.cpp under MATRIX_PREFIX.
#
# Only a fallback: an already-exported value is left alone, and
# matrix-env.local.sh is sourced below so a non-default build still wins. An
# unrecognised OS is left unset rather than guessed — this file is *sourced*, so
# exiting here would kill the caller's shell.
if [ -z "${MATRIX_LLAMA_SERVER:-}" ]; then
    case "$(uname -s)" in
        Darwin) export MATRIX_LLAMA_SERVER=/Users/Shared/llama/llama.cpp-master/build/bin/llama-server ;;
        Linux)  export MATRIX_LLAMA_SERVER="${MATRIX_PREFIX:-/opt/matrix}/llama.cpp/build/bin/llama-server" ;;
    esac
fi

# vLLM only; llama-server and MLX ignore it, so it is safe to export always.
#
# FlashInfer JIT-compiles its top-k/top-p sampling kernel at engine start using
# whatever nvcc is on PATH. When the system CUDA toolkit is older than the one
# torch was built against, that compile fails on FlashInfer's bundled CCCL
# headers and the engine dies with "EngineCore failed to start" — which reads
# like an OOM and is not. PyTorch-native sampling is correct and costs nothing
# at temperature 0. Unset once the toolkit matches torch's CUDA major version.
#
# cofiswarm-2-launch.sh exports this too; keeping it here as well is what makes
# `brewctl up --engine vllm` behave identically to going through the wrapper.
export VLLM_USE_FLASHINFER_SAMPLER="${VLLM_USE_FLASHINFER_SAMPLER:-0}"

# Machine-specific overrides (e.g. MATRIX_LLAMA_SERVER pointing at your local
# llama.cpp build) live in matrix-env.local.sh, which is gitignored so absolute
# paths never get committed. Sourced here if present.
_matrix_env_local="$(dirname "${BASH_SOURCE[0]}")/matrix-env.local.sh"
[ -f "$_matrix_env_local" ] && source "$_matrix_env_local"
unset _matrix_env_local

# Reorg: the `orchestration` package now lives under ccc_inf/. The orchestrate
# sidecar is launched as `python -m orchestration...` with cwd=REPO, so make the
# package importable for every process that inherits this env.
_ccc_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PYTHONPATH="${_ccc_root}/ccc_inf:${PYTHONPATH:-}"
unset _ccc_root
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
