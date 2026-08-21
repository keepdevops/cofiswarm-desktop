#!/usr/bin/env bash
# rebuild-binaries.sh — clean-rebuild coordinator/proxy/config_service, then
# recreate the vLLM backend env (matrix-vllm).
#
# npm run build:bin is incremental, and extra args land on the last command, so
# `npm run build:bin -- --clean` does not work. This is the one command that
# both clean-rebuilds the C++ stack and installs it.
#
# Usage:
#   bash ccc_scripts/build/rebuild-binaries.sh [flags]
#
# Flags:
#   --no-vllm, --cpp-only   C++ only (skip matrix-vllm)
#   --vllm-only             skip C++
#   --incremental           omit --clean (same as npm run build:bin)
#   --debug                 CMAKE_BUILD_TYPE=Debug
#   --sanitize              build with AddressSanitizer
#   -h, --help              this help
#
# Default: C++ clean rebuild + install, then install-linux-vllm.sh --force.
# vLLM is Linux x86_64 + NVIDIA only; on Darwin the vLLM step is skipped.
set -euo pipefail

log() { echo "[rebuild-bin] $*" >&2; }
err() { echo "[rebuild-bin] ERROR: $*" >&2; }

ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
[ -f "$ROOT/package.json" ] || { err "could not locate repo root (no package.json above $0)"; exit 1; }

CMAKE_SH="$ROOT/ccc_scripts/yyyyy/build_cpp_cmake.sh"
INSTALL_SH="$ROOT/ccc_scripts/yyyyy/install_cpp_binaries.sh"
VLLM_SH="$ROOT/ccc_scripts/install-linux-vllm.sh"

DO_CPP=1
DO_VLLM=1
DO_CLEAN=1
CMAKE_FLAGS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --no-vllm|--cpp-only) DO_VLLM=0 ;;
    --vllm-only)          DO_CPP=0 ;;
    --incremental)        DO_CLEAN=0 ;;
    --debug)              CMAKE_FLAGS+=(--debug) ;;
    --sanitize)           CMAKE_FLAGS+=(--sanitize) ;;
    -h|--help)            sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) err "unknown flag: $1"; exit 2 ;;
  esac
  shift
done

if [ "$DO_CPP" -eq 0 ] && [ "$DO_VLLM" -eq 0 ]; then
  err "--cpp-only and --vllm-only together leave nothing to do."
  exit 2
fi

rebuild_cpp() {
  [ -f "$CMAKE_SH" ]   || { err "missing $CMAKE_SH"; exit 1; }
  [ -f "$INSTALL_SH" ] || { err "missing $INSTALL_SH"; exit 1; }

  local clean=()
  [ "$DO_CLEAN" -eq 1 ] && clean+=(--clean)

  if [ "$DO_CLEAN" -eq 1 ]; then
    log "C++: clean rebuild (coordinator, proxy, matrix_config_service)"
  else
    log "C++: incremental rebuild (coordinator, proxy, matrix_config_service)"
  fi
  # ${arr[@]+"${arr[@]}"} : macOS bash 3.2 + set -u treats empty arrays as unbound.
  bash "$CMAKE_SH" ${clean[@]+"${clean[@]}"} ${CMAKE_FLAGS[@]+"${CMAKE_FLAGS[@]}"} \
    || { err "C++ cmake build failed"; exit 1; }
  bash "$INSTALL_SH" \
    || { err "C++ install failed"; exit 1; }
  log "C++ done"
}

rebuild_vllm() {
  if [ "$(uname -s)" != "Linux" ]; then
    log "vLLM: skipped ($(uname -s)/$(uname -m) — installer is Linux x86_64 + NVIDIA only)"
    return 0
  fi
  [ -f "$VLLM_SH" ] || { err "missing $VLLM_SH"; exit 1; }
  log "vLLM: recreating conda env matrix-vllm (--force)"
  bash "$VLLM_SH" --force \
    || { err "vLLM rebuild failed"; exit 1; }
  log "vLLM done"
}

[ "$DO_CPP" -eq 1 ]  && rebuild_cpp
[ "$DO_VLLM" -eq 1 ] && rebuild_vllm
log "all requested steps finished"
