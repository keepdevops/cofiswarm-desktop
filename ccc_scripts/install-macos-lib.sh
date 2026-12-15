#!/usr/bin/env bash
# install-macos-lib.sh — helpers for install-macos.sh (sourced, not run).
#
# Every check here reports the exact command that would fix it. Nothing is
# installed unless ASSUME_YES=1, and nothing at all under CHECK_ONLY=1.

log()  { echo "[install-macos] $*"; }
warn() { echo "[install-macos] ⚠️  $*" >&2; }
err()  { echo "[install-macos] ❌ $*" >&2; }

# Node major accepted as already-good; matches package.json "engines".
NODE_MAJOR_MIN="${NODE_MAJOR_MIN:-22}"
# Homebrew formulae the native build links or drives (git and clang come with
# the Command Line Tools). ninja is optional: CMake falls back to Make without it.
BREW_REQUIRED=(cmake pkg-config)
BREW_OPTIONAL=(ninja)

# run_or_report CMD... — run it under --yes, otherwise print it and fail.
run_or_report() {
  if [ "${CHECK_ONLY:-0}" -eq 0 ] && [ "${ASSUME_YES:-0}" -eq 1 ]; then
    log "running: $*"
    "$@" || { err "failed: $*"; return 1; }
  else
    warn "needed:  $*"
    return 1
  fi
}

check_platform() {
  [ "$(uname -s)" = "Darwin" ] \
    || { err "this installer is macOS-only (found $(uname -s)). On Linux use install-linux.sh."; return 1; }
  # Rosetta reports x86_64 for a translated shell on an M-series Mac; ask the
  # kernel instead so that case gets the right message.
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" != "1" ]; then
    err "Intel Macs are not supported — the CLI refuses to run there. Apple Silicon is required."
    return 1
  fi
  [ "$(uname -m)" = "arm64" ] \
    || warn "this shell runs under Rosetta (x86_64). Open a native arm64 terminal before building."
  # shellcheck source=yyyyy/macos_target.sh
  . "$(dirname "${BASH_SOURCE[0]}")/yyyyy/macos_target.sh"
  local ver; ver="$(sw_vers -productVersion)"
  [ "$(printf '%s\n%s\n' "$ver" "$MATRIX_MACOS_MIN" | sort -V | head -n 1)" = "$MATRIX_MACOS_MIN" ] \
    || { err "You need to upgrade to macOS ${MATRIX_MACOS_MIN%.0} or newer to run Cofiswarm Desktop (this Mac has $ver)."; return 1; }
  log "platform macOS $ver / Apple Silicon ✓"
}

check_clt() {
  if xcode-select -p >/dev/null 2>&1 && xcrun -find clang >/dev/null 2>&1; then
    log "Command Line Tools ✓ ($(xcrun clang --version 2>/dev/null | head -1))"
    return 0
  fi
  err "Xcode Command Line Tools missing (C++17 compiler, git, SDK)."
  err "  install with:  xcode-select --install   (opens a GUI dialog; re-run this script after)"
  return 1
}

find_brew() {
  BREW_BIN="$(command -v brew 2>/dev/null || true)"
  if [ -z "$BREW_BIN" ] && [ -x /opt/homebrew/bin/brew ]; then
    BREW_BIN=/opt/homebrew/bin/brew
  fi
  if [ -z "$BREW_BIN" ]; then
    err "Homebrew not found. Install it from https://brew.sh, then re-run."
    return 1
  fi
  log "Homebrew ✓ ($BREW_BIN)"
}

check_brew_packages() {
  local missing=() pkg rc=0
  for pkg in "${BREW_REQUIRED[@]}"; do
    "$BREW_BIN" list --formula "$pkg" >/dev/null 2>&1 || missing+=("$pkg")
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    run_or_report "$BREW_BIN" install "${missing[@]}" || rc=1
  else
    log "brew packages ✓ (${BREW_REQUIRED[*]})"
  fi
  for pkg in "${BREW_OPTIONAL[@]}"; do
    "$BREW_BIN" list --formula "$pkg" >/dev/null 2>&1 \
      || log "optional: '$BREW_BIN install $pkg' speeds up the CMake build"
  done
  return "$rc"
}

check_node() {
  local major=0
  if command -v node >/dev/null 2>&1; then
    major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  fi
  if [ "$major" -ge "$NODE_MAJOR_MIN" ]; then
    log "Node $(node -v) / npm $(npm -v) ✓ (need ≥ $NODE_MAJOR_MIN)"
    return 0
  fi
  if [ "$major" -eq 0 ]; then
    warn "Node.js not found (need ≥ $NODE_MAJOR_MIN)."
  else
    warn "Node $(node -v) is too old (need ≥ $NODE_MAJOR_MIN, package.json engines)."
  fi
  run_or_report "$BREW_BIN" install node || return 1
  hash -r
  command -v node >/dev/null 2>&1 \
    || { err "node still not on PATH after install — open a new shell and re-run."; return 1; }
}

check_docker() {
  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    log "Docker ✓ (running)"
  elif command -v docker >/dev/null 2>&1; then
    warn "Docker is installed but not running — start Docker Desktop before launching (RAG/pgvector)."
  else
    warn "Docker not found. RAG needs it for pgvector: https://www.docker.com/products/docker-desktop"
    warn "  The stack still runs without it; only RAG is unavailable."
  fi
  return 0
}

# Sets CONDA_BIN. Miniforge is the supported distribution (conda-forge default).
find_conda() {
  CONDA_BIN="${CONDA_EXE:-}"
  if [ -z "$CONDA_BIN" ] || [ ! -x "$CONDA_BIN" ]; then
    local cand
    for cand in "$HOME"/{miniforge3,mambaforge,miniconda3,anaconda3}/bin/conda \
                /opt/homebrew/Caskroom/miniforge/base/bin/conda; do
      [ -x "$cand" ] && { CONDA_BIN="$cand"; break; }
    done
  fi
  if [ -z "$CONDA_BIN" ] || [ ! -x "$CONDA_BIN" ]; then
    warn "conda not found (needed for the 'vllm-env' control-plane env)."
    run_or_report "$BREW_BIN" install --cask miniforge || return 1
    CONDA_BIN=/opt/homebrew/Caskroom/miniforge/base/bin/conda
    [ -x "$CONDA_BIN" ] || { err "miniforge installed but $CONDA_BIN is missing."; return 1; }
    warn "run '$CONDA_BIN init \"\$(basename \"\$SHELL\")\"' once so 'conda activate' works in new shells."
  fi
  log "conda ✓ ($CONDA_BIN)"
}

# Creates or updates 'vllm-env' from environment.yml. The name is load-bearing:
# cofiswarm-check-conda.sh matches it exactly.
ensure_vllm_env() {
  local yml="$ROOT/environment.yml"
  if "$CONDA_BIN" env list 2>/dev/null | awk '{print $1}' | grep -qx vllm-env; then
    if [ "${UPDATE_ENV:-0}" -eq 1 ]; then
      run_or_report "$CONDA_BIN" env update -n vllm-env -f "$yml" || return 1
    fi
    log "conda env 'vllm-env' ✓ (--update-env to re-sync it with environment.yml)"
  else
    run_or_report "$CONDA_BIN" env create -n vllm-env -f "$yml" || return 1
  fi
}

# check_macho_arm64 FILE — the binary exists, is arm64 Mach-O, and has no
# absolute Homebrew dylib links (bundle_native_libs.sh rewrote them to @rpath).
check_macho_arm64() {
  local f="$1"
  [ -x "$f" ] || { err "missing: $f"; return 1; }
  file "$f" | grep -q 'Mach-O 64-bit executable arm64' \
    || { err "$f is not an arm64 Mach-O executable"; return 1; }
  if otool -L "$f" | tail -n +2 | grep -q '/opt/homebrew'; then
    err "$f still links Homebrew dylibs by absolute path — bundle_native_libs.sh did not run"
    return 1
  fi
}
