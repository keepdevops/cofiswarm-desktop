#!/usr/bin/env bash
# install-macos.sh — from-source bootstrap for Cofiswarm Desktop on Apple Silicon.
#
# One command from a fresh `git clone` to a launchable stack: prerequisite
# checks, Homebrew packages, the 'vllm-env' conda env, `npm ci`, the native
# build, llama.cpp, optional model download, and a pre-flight check.
# The macOS counterpart of install-linux.sh; requirements are in INSTALL.md.
#
# Usage:  bash ccc_scripts/install-macos.sh [flags]
#
# Flags:
#   --yes            install what is missing (brew packages, Node, Miniforge,
#                    the conda env). Default: report the commands only.
#   --check-only     preflight only — never install, never build
#   --no-build       skip `npm ci` + `npm run build:bin`
#   --no-llama       skip the llama.cpp clone + build (ccc_scripts/llama.sh)
#   --no-python      skip the conda env (C++-only: no orchestrate, no RAG)
#   --update-env     re-sync an existing 'vllm-env' with environment.yml
#   --models         also fetch the default GGUF models (models_hf.sh; many GB)
#   -h, --help       this help
#
# Env:
#   MATRIX_PREFIX    install tree root (default: /opt/cofiswarm-desktop)
#   NODE_MAJOR_MIN   lowest Node major accepted (default: 22, package.json engines)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=./install-macos-lib.sh
source "$(dirname "$0")/install-macos-lib.sh"

ASSUME_YES=0; CHECK_ONLY=0; DO_BUILD=1; DO_LLAMA=1; DO_PYTHON=1; DO_MODELS=0
UPDATE_ENV=0
PREFLIGHT_FAIL=0
# Under --check-only a failed check is recorded and the run continues, so ONE
# run reports everything; otherwise it is fatal immediately.
gate_fail() { PREFLIGHT_FAIL=1; [ "$CHECK_ONLY" -eq 1 ] || exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --yes|-y)     ASSUME_YES=1 ;;
    --check-only) CHECK_ONLY=1 ;;
    --no-build)   DO_BUILD=0 ;;
    --no-llama)   DO_LLAMA=0 ;;
    --no-python)  DO_PYTHON=0 ;;
    --update-env) UPDATE_ENV=1 ;;
    --models)     DO_MODELS=1 ;;
    # Keep this range pinned to the comment block above (line 2 → last Env line).
    -h|--help)    sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) err "unknown flag: $1"; exit 2 ;;
  esac
  shift
done
export ASSUME_YES CHECK_ONLY UPDATE_ENV
[ "$CHECK_ONLY" -eq 1 ] && log "--check-only: reporting only, nothing is installed or built."
[ "$CHECK_ONLY" -eq 0 ] && [ "$ASSUME_YES" -eq 0 ] \
  && log "no --yes: missing pieces are reported with the command to fix them."

# ── 1/8  Platform + compiler ─────────────────────────────────────────────────
check_platform || exit 1
check_clt || gate_fail

# ── 2/8  Homebrew packages ───────────────────────────────────────────────────
find_brew || exit 1
check_brew_packages || gate_fail

# ── 3/8  Node.js ─────────────────────────────────────────────────────────────
check_node || gate_fail

# ── 4/8  Docker (optional: RAG / pgvector) ───────────────────────────────────
check_docker

# ── 5/8  Python control plane: conda env 'vllm-env' ──────────────────────────
# Not the vLLM backend (that is 'matrix-vllm', Linux/NVIDIA only). It holds
# brewctl, the orchestration package and the RAG sidecar, for every engine.
if [ "$DO_PYTHON" -eq 1 ]; then
  if find_conda; then
    ensure_vllm_env || gate_fail
  else
    gate_fail
  fi
else
  log "--no-python: skipping the conda env (orchestrate modes and RAG unavailable)."
fi

if [ "$CHECK_ONLY" -eq 1 ]; then
  if [ "$PREFLIGHT_FAIL" -eq 1 ]; then
    err "preflight found problems — fix the items above, or re-run with --yes."
    exit 1
  fi
  log "preflight OK — re-run without --check-only to build."
  exit 0
fi
if [ "$PREFLIGHT_FAIL" -eq 1 ]; then
  err "prerequisites missing — re-run with --yes to install them."
  exit 1
fi

# ── 6/8  Node deps + native binaries ─────────────────────────────────────────
# `npm ci` installs exactly package-lock.json. The postinstall's sidecar venv is
# skipped: the source checkout uses the conda env instead.
if [ "$DO_BUILD" -eq 1 ]; then
  log "installing Node dependencies (npm ci)…"
  ( cd "$ROOT" && MATRIX_SKIP_POSTINSTALL=1 npm ci ) \
    || { err "npm ci failed — see the output above."; exit 1; }

  log "building C++ coordinator + proxy into dist/bin (npm run build:bin)…"
  ( cd "$ROOT" && CONDA_EXE="${CONDA_BIN:-}" npm run build:bin ) \
    || { err "C++ build failed. Check: the macos-deps lines above (needs conda + network); xcode-select -p"; exit 1; }

  for b in proxy coordinator; do
    check_macho_arm64 "$ROOT/dist/bin/$b" || exit 1
  done
  log "native binaries built ✓ (dist/bin, libraries bundled into dist/bin/lib)"
else
  log "--no-build: skipping npm ci + build:bin."
fi

# ── 7/8  llama.cpp (the model server) ────────────────────────────────────────
# Non-fatal like the Linux stage: without llama-server the UI, proxy and
# coordinator still come up; only model-serving agents fail.
LLAMA_NOTE="skipped (--no-llama) — run: bash ccc_scripts/llama.sh"
if [ "$DO_LLAMA" -eq 1 ]; then
  log "building llama.cpp (Metal, static) via llama.sh — 3-8 minutes…"
  if bash "$ROOT/ccc_scripts/llama.sh"; then
    LLAMA_NOTE="built ✓ ${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/llama.cpp/build/bin/llama-server"
  else
    LLAMA_NOTE="FAILED — see above; re-run: bash ccc_scripts/llama.sh"
    warn "llama.cpp was not built — model-serving agents will not answer until it is."
  fi
fi

# ── 8/8  Models + pre-flight ─────────────────────────────────────────────────
MODEL_DIR="${MATRIX_MODEL_DIR:-${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/models}"
if [ "$DO_MODELS" -eq 1 ]; then
  log "fetching default GGUF models into $MODEL_DIR (models_hf.sh)…"
  bash "$ROOT/ccc_scripts/models_hf.sh" \
    || warn "model download incomplete — re-run: bash ccc_scripts/models_hf.sh (skips files already present)"
fi

if [ "$DO_PYTHON" -eq 1 ]; then
  log "running pre-flight (brewctl check) in vllm-env…"
  ( cd "$ROOT" && "$CONDA_BIN" run -n vllm-env python ccc_scripts/brewctl check ) \
    || warn "brewctl check reported problems (usually just: no models / no llama-server yet)."
fi

cat <<EOF

[install-macos] done. Next steps:

  1. llama.cpp: $LLAMA_NOTE
  2. Models live in $MODEL_DIR (override with MATRIX_MODEL_DIR).
     Fetch the defaults:   bash ccc_scripts/models_hf.sh   (--list to see them)
  3. Launch:               conda activate vllm-env && ./ccc_scripts/cofiswarm-2-launch.sh
  4. Open:                 http://localhost:3000

  Notes:
    * The stack binds 127.0.0.1 only; there is no auth in front of the proxy.
    * If the proxy dies with "Code Signature Invalid":
        codesign --force --sign - dist/bin/proxy
    * To build the shippable dist/ instead:   bash ccc_scripts/build-dist.sh
EOF
