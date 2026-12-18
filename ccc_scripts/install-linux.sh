#!/usr/bin/env bash
# install-linux.sh — from-source bootstrap for Matrix Swarm on Linux (x64/arm64).
#
# Fills the INSTALL.md "Path B" gap: prereq checks, C++ build deps, native build,
# CUDA + llama.cpp, Python sidecar deps, pre-flight. For the prebuilt tarball use
# dist-install.sh.
#
# Usage:  bash ccc_scripts/install-linux.sh [flags]
#
# The sidecar deps land in whatever Python environment is already active: run this
# from an activated conda env (Miniconda/Miniforge) and it installs there, with no
# venv involved. Only a run with no conda env active falls back to ./.venv.
#
# Flags:
#   --yes            install missing system packages with sudo, and Node via nvm
#                    (default: report the commands only)
#   --check-only     preflight only — never install, never build
#   --no-build       skip `npm install` + `npm run build:bin`
#   --no-cuda        skip the CUDA toolkit stage — llama.cpp is then built
#                    CPU-only even on an NVIDIA box
#   --no-llama       skip the llama.cpp clone + build entirely
#   --no-python      skip the Python sidecar deps (C++-only: no orchestrate, no RAG)
#   --conda          create the conda env 'vllm-env' from environment-linux.yml
#                    (for a fresh box — not needed if one is already activated)
#   --venv           force the ./.venv path even inside an active conda env
#   --python BIN     python interpreter to use — implies --venv (default: python3)
#   --models         fetch the catalogue's default GGUF models into
#                    /etc/opt/llama/models (several GB; an existing file is kept)
#   -h, --help       this help
#
# Env:
#   MATRIX_PREFIX    install tree root (default: /opt/cofiswarm-desktop)
#   MATRIX_MODEL_DIR model files (default: /etc/opt/llama/models)
#   MATRIX_NODE_VERSION  Node major to install via nvm (default: 22 LTS)
#   NODE_MAJOR_MIN       lowest Node major accepted as already-good (default: 22)
#   MATRIX_CUDA_ARCH     CMAKE_CUDA_ARCHITECTURES value (default: read from
#                        nvidia-smi, falling back to CMake's "native")
#   MATRIX_CUDA_HOST_CXX host compiler handed to nvcc (default: probed, since
#                        distro CUDA is often older than the distro gcc)
#   MATRIX_LLAMA_REPO    llama.cpp git remote (default: ggml-org/llama.cpp)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=./install-linux-pkgs.sh
source "$(dirname "$0")/install-linux-pkgs.sh"
# shellcheck source=./install-linux-tree.sh
source "$(dirname "$0")/install-linux-tree.sh"
# shellcheck source=./install-linux-node.sh
source "$(dirname "$0")/install-linux-node.sh"
# shellcheck source=./install-linux-cuda.sh
source "$(dirname "$0")/install-linux-cuda.sh"
# shellcheck source=./install-linux-llama.sh
source "$(dirname "$0")/install-linux-llama.sh"
# shellcheck source=install-linux-sysdeps.sh
source "$(dirname "$0")/install-linux-sysdeps.sh"
# shellcheck source=install-linux-python.sh
source "$(dirname "$0")/install-linux-python.sh"

ASSUME_YES=0; CHECK_ONLY=0; DO_BUILD=1; DO_PYTHON=1; USE_CONDA=0; PY=python3
FORCE_VENV=0; DO_CUDA=1; DO_LLAMA=1; DO_MODELS=0
CUDA_OK=0        # 1 once nvcc + a usable host compiler are in hand
MISSING=()
PREFLIGHT_FAIL=0

# Under --check-only a missing prerequisite is recorded and the preflight keeps
# going (so ONE run reports everything); otherwise it is fatal immediately.
gate_fail() { PREFLIGHT_FAIL=1; [ "$CHECK_ONLY" -eq 1 ] || exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --yes|-y)     ASSUME_YES=1 ;;
    --check-only) CHECK_ONLY=1 ;;
    --no-build)   DO_BUILD=0 ;;
    --no-cuda)    DO_CUDA=0 ;;
    --no-llama)   DO_LLAMA=0 ;;
    --no-python)  DO_PYTHON=0 ;;
    --conda)      USE_CONDA=1 ;;
    --venv)       FORCE_VENV=1 ;;
    # An explicit interpreter is an explicit choice of environment, so it also
    # opts out of the active-conda detection below.
    --python)     shift; PY="${1:?--python needs an interpreter}"; FORCE_VENV=1 ;;
    --models)     DO_MODELS=1 ;;
    # Keep this range pinned to the comment block above (line 2 → the last Env
    # line, currently 40): a flag documented there and not printed here is a flag
    # nobody finds.
    -h|--help)    sed -n '2,40p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) err "unknown flag: $1"; exit 2 ;;
  esac
  shift
done
export ASSUME_YES

# ── Python environment mode ──────────────────────────────────────────────────
# Resolved once, here, so stages 3, 6 and 7 cannot disagree about where the
# sidecar deps live:
#   conda-active  a conda env is already activated — install straight into it.
#                 The normal case on a Miniconda/Miniforge box, and the reason no
#                 venv (and no python3-venv package) is needed there.
#   conda-create  --conda: build 'vllm-env' from environment-linux.yml first.
#   venv          --venv / --python / no conda in sight: fall back to ./.venv.
PY_MODE=none
if [ "$DO_PYTHON" -eq 1 ]; then
  if [ "$USE_CONDA" -eq 1 ]; then
    PY_MODE=conda-create
  elif [ "$FORCE_VENV" -eq 0 ] && [ -n "${CONDA_PREFIX:-}" ]; then
    # An activated env with no interpreter is a bare `conda create -n NAME` that
    # was never given packages. Falling back to a venv here would quietly build
    # the thing the operator chose conda to avoid, so say so and stop.
    [ -x "$CONDA_PREFIX/bin/python" ] || {
      err "conda env '${CONDA_DEFAULT_ENV:-?}' is active but has no interpreter at $CONDA_PREFIX/bin/python."
      err "Populate it, then re-run:   conda env update -n ${CONDA_DEFAULT_ENV:-vllm-env} -f $ROOT/environment-linux.yml"
      err "Or bypass conda for this run with --venv."
      exit 1
    }
    PY_MODE=conda-active
    PY="$CONDA_PREFIX/bin/python"
  else
    PY_MODE=venv
  fi
fi
case "$PY_MODE" in
  conda-active) log "python env: active conda env '${CONDA_DEFAULT_ENV:-?}' — deps go there, no venv" ;;
  conda-create) log "python env: --conda — will create conda env 'vllm-env'" ;;
  venv)         log "python env: venv at $ROOT/.venv (interpreter: $PY)" ;;
  none)         log "python env: --no-python — sidecars skipped" ;;
esac

# ── 1/9  Platform gate ───────────────────────────────────────────────────────
[ "$(uname -s)" = "Linux" ] || { err "this installer is Linux-only (found $(uname -s)). On macOS use: bash ccc_scripts/install-macos.sh"; exit 1; }
case "$(uname -m)" in
  x86_64|aarch64|arm64) : ;;
  *) err "unsupported arch $(uname -m) — need x86_64 or aarch64."; exit 1 ;;
esac
log "platform Linux/$(uname -m) ✓   repo root: $ROOT"
detect_pkg_mgr || exit 1

# ── 2/9  Node.js ─────────────────────────────────────────────────────────────
# Distro nodejs is routinely EOL (apt still ships Node 18 on several releases),
# so this installs a pinned Node via nvm rather than through the package manager
# — see install-linux-node.sh for why nvm and why 22.
#
# Same --check-only trick as the package and tree stages below: report the exact
# commands, install nothing. A function-call assignment prefix would leak the
# flag back into the caller, so flip it explicitly and restore it.
if [ "$CHECK_ONLY" -eq 1 ]; then
  _prev_yes="$ASSUME_YES"; ASSUME_YES=0
  ensure_node || gate_fail
  ASSUME_YES="$_prev_yes"
else
  ensure_node || gate_fail
  # Pinned for every later `nvm use` in this repo. Best-effort: a read-only
  # checkout must not fail an install that has otherwise succeeded.
  write_nvmrc "$ROOT/.nvmrc" || warn "could not write .nvmrc — continuing."
fi

# ── 3/9  Build + runtime system packages ─────────────────────────────────────
stage_system_packages

# ── 4/9  On-disk install tree ────────────────────────────────────────────────
# Created BEFORE the expensive npm + C++ build: it needs sudo, and discovering a
# permissions problem after a ten-minute build wastes the whole run.
if [ "$CHECK_ONLY" -eq 1 ]; then
  # Same trick as the package stage — report the command, never run it. A
  # function-call assignment prefix would leak back into the caller, so flip the
  # flag explicitly and restore it.
  _prev_yes="$ASSUME_YES"; ASSUME_YES=0
  create_install_tree || PREFLIGHT_FAIL=1
  ASSUME_YES="$_prev_yes"
else
  create_install_tree || exit 1
  write_env_local "$ROOT/ccc_scripts/matrix-env.local.sh" || exit 1
fi

# ── 5/9  GPU + CUDA toolkit ──────────────────────────────────────────────────
stage_cuda

# ── 6/9  Node deps + native binaries ─────────────────────────────────────────
if [ "$DO_BUILD" -eq 1 ]; then
  log "installing Node dependencies (npm install)…"
  ( cd "$ROOT" && npm install ) || { err "npm install failed — see the output above."; exit 1; }

  log "building C++ coordinator + proxy (npm run build:bin)…"
  ( cd "$ROOT" && npm run build:bin ) \
    || { err "C++ build failed. Check that libpq/prometheus-cpp dev headers are visible to pkg-config."; exit 1; }

  # "file exists and is executable" is NOT enough: a working tree synced from a
  # Mac can already carry Mach-O binaries, so a build that silently produced
  # nothing would still pass. Require a Linux ELF where build:bin installs them
  # (install_cpp_binaries.sh -> dist/bin/, or MATRIX_BIN_DIR, relative to ROOT).
  BIN_DIR="${MATRIX_BIN_DIR:-dist/bin}"
  case "$BIN_DIR" in /*) ;; *) BIN_DIR="$ROOT/$BIN_DIR" ;; esac
  for b in coordinator proxy; do
    cand="$BIN_DIR/$b"
    if [ ! -x "$cand" ]; then
      err "build reported success but $cand was not produced — aborting."; exit 1
    fi
    if [ "$(head -c 4 "$cand" | tr -d '\0')" != "$(printf '\177ELF')" ]; then
      err "$cand is not a Linux ELF binary (stale build from another OS?) — aborting."; exit 1
    fi
  done
  log "native binaries built ✓"
else
  log "--no-build: skipping npm install + build:bin."
fi

# ── 7/9  llama.cpp (the model server) ────────────────────────────────────────
# MATRIX_LLAMA_SERVER already points at $MATRIX_PREFIX/llama.cpp/build/bin/
# llama-server — matrix-env.sh and cofiswarm-2-launch.sh derive it (stage 4
# pins it only for a non-default prefix). This is the stage that makes the
# file exist. Like the CUDA stage it is non-fatal: a missing llama-server only
# warns at launch, and the UI/proxy/coordinator come up without it.
LLAMA_RESULT="skipped"
if [ "$DO_LLAMA" -eq 0 ]; then
  log "--no-llama: skipping the llama.cpp clone + build."
else
  if build_llama_cpp; then
    LLAMA_RESULT="$LLAMA_BACKEND"
  else
    LLAMA_RESULT="failed"
    warn "llama.cpp was not built — the stack still starts, but no model-serving"
    warn "  agent will answer until MATRIX_LLAMA_SERVER points at a working binary."
  fi
fi

# ── 8/10  Python sidecar deps ────────────────────────────────────────────────
stage_python_deps

# ── 9/10  Default GGUF models ────────────────────────────────────────────────
# The stock roster names files under ${MATRIX_MODEL_DIR}. Linux keeps those
# files at /etc/opt/llama/models (write_env_local records the export). --models
# fetches the catalogue defaults; an existing file is left in place.
export MATRIX_MODEL_DIR="$LINUX_MODEL_DIR"
if [ "$DO_MODELS" -eq 1 ] && [ "$CHECK_ONLY" -eq 0 ]; then
  log "fetching default GGUF models into $MATRIX_MODEL_DIR …"
  bash "$ROOT/ccc_scripts/models_hf.sh" \
    || warn "model download failed — re-run: MATRIX_MODEL_DIR=$MATRIX_MODEL_DIR bash ccc_scripts/models_hf.sh"
elif [ "$DO_MODELS" -eq 1 ]; then
  log "--check-only: would fetch default GGUF models into $MATRIX_MODEL_DIR"
fi

# ── 10/10  Pre-flight ────────────────────────────────────────────────────────
# brewctl imports orchestration.*, so it must run under the interpreter that
# actually has the sidecar deps — not whatever python3 is on PATH.
if [ "$PY_MODE" = conda-create ]; then
  RUN_PY=("$CONDA_BIN" run -n vllm-env python)
  LAUNCH_HINT="$CONDA_BIN activate vllm-env && ./ccc_scripts/cofiswarm-2-launch.sh"
elif [ "$PY_MODE" = conda-active ]; then
  RUN_PY=("$PY")
  # cofiswarm-check-conda.sh matches CONDA_DEFAULT_ENV against 'vllm-env' exactly,
  # so only that env may use the blessed wrapper; any other goes via brewctl.
  if [ "${CONDA_DEFAULT_ENV:-}" = vllm-env ]; then
    LAUNCH_HINT="./ccc_scripts/cofiswarm-2-launch.sh"
  else
    LAUNCH_HINT="ccc_scripts/brewctl up --no-index   # env '${CONDA_DEFAULT_ENV:-?}' active"
  fi
elif [ -x "$ROOT/.venv/bin/python" ]; then
  RUN_PY=("$ROOT/.venv/bin/python")
  LAUNCH_HINT="$ROOT/.venv/bin/python ccc_scripts/brewctl up --no-index"
else
  RUN_PY=("$PY")
  LAUNCH_HINT="$PY ccc_scripts/brewctl up --no-index"
fi

log "running pre-flight (brewctl check)…"
( cd "$ROOT" && "${RUN_PY[@]}" ccc_scripts/brewctl check ) \
  || warn "brewctl check reported problems (usually just: no models / no llama-server yet)."

# The llama.cpp line reports what was actually produced, not what was intended —
# "built with CUDA" is the one claim a GPU user needs to be able to trust.
llama_paths
case "$LLAMA_RESULT" in
  cuda)    LLAMA_NOTE="llama-server built WITH CUDA (arch ${CUDA_ARCH:-?}) ✓
     $LLAMA_BIN
     Llama agents offload automatically: the proxy sees the GPU and defaults every
     llama group to --n-gpu-layers 99 (gpu_detect.h). No config change needed —
     pin \"gpu_layers\" per agent, or MATRIX_DEFAULT_GPU_LAYERS globally, to cap it." ;;
  cpu)     LLAMA_NOTE="llama-server built CPU-only:
     $LLAMA_BIN
     To add GPU support later: install CUDA, then
       rm -rf $LLAMA_BUILD && bash ccc_scripts/install-linux.sh --yes --no-build --no-python" ;;
  skipped) LLAMA_NOTE="llama.cpp was NOT built (--no-llama). Build it into
     $LLAMA_SRC, or point MATRIX_LLAMA_SERVER at your own binary in
     ccc_scripts/matrix-env.local.sh, before any llama agent can answer." ;;
  *)       LLAMA_NOTE="llama.cpp build FAILED — see the errors above. The stack will
     start without it; every model-serving agent will fail until it is fixed." ;;
esac

cat <<EOF

[install-linux] done. Next steps:

  1. $LLAMA_NOTE
  2. GGUF models live in $MATRIX_MODEL_DIR (recorded in
     ccc_scripts/matrix-env.local.sh). The stock roster needs these exact names:
       $MATRIX_MODEL_DIR/small/Llama-3.2-1B-Instruct-Q4_K_M.gguf
       $MATRIX_MODEL_DIR/small/Phi-4-mini-instruct-Q4_K_M.gguf
       $MATRIX_MODEL_DIR/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf
       $MATRIX_MODEL_DIR/large/DeepSeek-R1-Distill-Qwen-14B-Q4_K_M.gguf
     Fetch them with:  bash ccc_scripts/install-linux.sh --yes --no-build --no-python --no-llama --models
     or:               MATRIX_MODEL_DIR=$MATRIX_MODEL_DIR bash ccc_scripts/models_hf.sh
     vLLM, if you use it, installs into $MATRIX_PREFIX/vllm (x86_64 + NVIDIA).
  3. Launch the stack:        $LAUNCH_HINT
  4. Open:                    http://localhost:3000   → CONFIGURE → LAUNCH SWARM

  Notes for Linux:
    * MLX backends are Apple-Silicon only — use GGUF/llama.cpp or vLLM agents here.
    * cofiswarm-2-launch.sh requires the conda env 'vllm-env' (cofiswarm-check-conda.sh
      matches CONDA_DEFAULT_ENV). From any other env — or a venv install — call
      brewctl directly as shown above, or re-run with --conda to create 'vllm-env'.
    * Re-running this installer from an activated conda env installs the sidecar
      deps into that env; keep it activated when you launch the stack.
    * The stack binds 127.0.0.1 (loopback) by default — there is no auth in front
      of the proxy or coordinator. If you need to reach the UI from another
      machine, set MATRIX_BIND_HOST=0.0.0.0 and firewall the ports.
EOF
