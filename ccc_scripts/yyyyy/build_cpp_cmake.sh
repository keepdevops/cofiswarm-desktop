#!/usr/bin/env bash
# build_cpp_cmake.sh — CMake front-end for the Matrix native binaries.
#
# THE native build: `npm run build:bin`, build-dist.sh and brewctl's auto-rebuild
# all run this script with the same flags, so dev runs the bytes that ship.
# Configures + builds in parallel, then stages coordinator / proxy /
# matrix_config_service into the yyyyy tree root, where install_cpp_binaries.sh
# picks them up. Output depends on source, version and compiler only: no build
# paths or wall-clock time are embedded (see CMakeLists.txt).
#
# Usage:
#   bash ccc_scripts/yyyyy/build_cpp_cmake.sh [flags] [-- <extra cmake args>]
#
# Flags:
#   --clean          delete the build directory first (full rebuild)
#   --debug          CMAKE_BUILD_TYPE=Debug (default: Release)
#   --sanitize       build with AddressSanitizer
#   --no-fetch       fail instead of building prometheus-cpp in-tree
#   --build-dir DIR  build directory (default: <cpp tree>/build-cmake)
#   -h, --help       this help
set -euo pipefail

log()  { echo "[build-cmake] $*" >&2; }
err()  { echo "[build-cmake] ERROR: $*" >&2; }

# Repo root = nearest ancestor holding package.json.
ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
[ -f "$ROOT/package.json" ] || { err "could not locate repo root (no package.json above $0)"; exit 1; }

CPP_TREE="$ROOT/ccc_code/cpp/yyyyy"
[ -f "$CPP_TREE/CMakeLists.txt" ] || { err "missing $CPP_TREE/CMakeLists.txt — incomplete checkout?"; exit 1; }

python3 "$ROOT/ccc_scripts/gen_stack_defaults.py" \
  || { err "gen_stack_defaults.py failed"; exit 1; }

BUILD_DIR="$CPP_TREE/build-cmake"
BUILD_TYPE=Release
DO_CLEAN=0
SANITIZE=OFF
FETCH_PROM=ON
EXTRA_ARGS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --clean)     DO_CLEAN=1 ;;
    --debug)     BUILD_TYPE=Debug ;;
    --sanitize)  SANITIZE=ON ;;
    --no-fetch)  FETCH_PROM=OFF ;;
    --build-dir) shift; BUILD_DIR="${1:?--build-dir needs a directory}" ;;
    --)          shift; EXTRA_ARGS=("$@"); break ;;
    -h|--help)   sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) err "unknown flag: $1"; exit 2 ;;
  esac
  shift
done

# Version: the same single source of truth the bash build used — this product's
# package.json. Stamped into the coordinator and reported by /api/version.
MATRIX_VERSION="${MATRIX_VERSION:-${npm_package_version:-}}"
if [ -z "$MATRIX_VERSION" ]; then
  MATRIX_VERSION="$(node -p "require('$ROOT/package.json').version" 2>/dev/null || echo "")"
fi
if [ -z "$MATRIX_VERSION" ]; then
  err "could not read a version from $ROOT/package.json — /api/version would report 'dev'."
  err "Set MATRIX_VERSION=x.y.z explicitly, or fix package.json."
  exit 1
fi

# /api/version "built": the HEAD commit's time, so rebuilding the same source
# gives the same bytes. Uncommitted edits keep HEAD's stamp; the version and
# the source decide the binary, never the clock.
MATRIX_BUILD_DATE="${MATRIX_BUILD_DATE:-$(TZ=UTC git -C "$ROOT" log -1 --date=format-local:'%Y-%m-%d %H:%M:%S UTC' --format=%cd 2>/dev/null || true)}"
[ -n "$MATRIX_BUILD_DATE" ] || log "not a git checkout — /api/version 'built' will be empty."

command -v cmake >/dev/null 2>&1 || { err "cmake not found. Install it: apt install cmake | dnf install cmake | brew install cmake"; exit 1; }

# Ninja when available (parallel + fast incremental); fall back to Makefiles.
GEN_ARGS=()
if command -v ninja >/dev/null 2>&1; then
  GEN_ARGS=(-G Ninja)
else
  log "ninja not found — falling back to Unix Makefiles (slower). Install ninja for faster builds."
fi

[ "$DO_CLEAN" -eq 1 ] && { log "removing $BUILD_DIR"; rm -rf "$BUILD_DIR"; }

# One compiler rule for every build path (build_cpp_binaries.sh too): MATRIX_CC /
# MATRIX_CXX when set, else plain cc / c++ on PATH — never CC/CXX from the
# environment (conda's mlx-env sets CC=Homebrew clang, so a CMake build in that
# shell compiled C with a different compiler than the shipped build). Changing
# compiler on an existing build dir needs --clean.
CC_PATH="$(command -v "${MATRIX_CC:-cc}")"   || { err "C compiler not found: ${MATRIX_CC:-cc}"; exit 1; }
CXX_PATH="$(command -v "${MATRIX_CXX:-c++}")" || { err "C++ compiler not found: ${MATRIX_CXX:-c++}"; exit 1; }
log "compilers: $CXX_PATH — $("$CXX_PATH" --version 2>&1 | head -1)"

# ON on every platform — dev and dist must match. =0 is for experiments only.
NATIVE_COORD=ON
if [ "${MATRIX_MLX_NATIVE_COORD:-1}" != "1" ]; then
  NATIVE_COORD=OFF
  log "WARNING: MATRIX_MLX_NATIVE_COORD=${MATRIX_MLX_NATIVE_COORD} — this coordinator differs from the shipped build."
fi

log "configuring: $BUILD_TYPE, version $MATRIX_VERSION, native MLX coord $NATIVE_COORD"
# The ${arr[@]+"${arr[@]}"} form is required, not decorative: macOS ships bash
# 3.2, where `set -u` treats an EMPTY array expansion as an unbound variable and
# aborts. Plain "${EXTRA_ARGS[@]}" works on bash 5 (Linux) and dies on macOS.
cmake -S "$CPP_TREE" -B "$BUILD_DIR" ${GEN_ARGS[@]+"${GEN_ARGS[@]}"} \
  -DCMAKE_BUILD_TYPE="$BUILD_TYPE" \
  -DCMAKE_C_COMPILER="$CC_PATH" \
  -DCMAKE_CXX_COMPILER="$CXX_PATH" \
  -DMATRIX_VERSION="$MATRIX_VERSION" \
  -DMATRIX_BUILD_DATE="$MATRIX_BUILD_DATE" \
  -DMATRIX_SANITIZE_ADDRESS="$SANITIZE" \
  -DMATRIX_FETCH_PROMETHEUS="$FETCH_PROM" \
  -DMATRIX_MLX_NATIVE_COORD="$NATIVE_COORD" \
  ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"} \
  || { err "cmake configure failed — see the output above for the missing dependency."; exit 1; }

JOBS="$( (command -v nproc >/dev/null 2>&1 && nproc) \
      || (command -v sysctl >/dev/null 2>&1 && sysctl -n hw.ncpu) \
      || echo 2 )"
log "building with $JOBS parallel jobs…"
cmake --build "$BUILD_DIR" --parallel "$JOBS" \
  || { err "build failed — see the output above."; exit 1; }

# Stage into the cpp tree root so install_cpp_binaries.sh finds the binaries
# exactly where the bash build used to leave them.
for b in coordinator proxy matrix_config_service; do
  built="$BUILD_DIR/$b"
  [ -f "$built" ] || { err "expected binary not produced: $built"; exit 1; }
  cp -f "$built" "$CPP_TREE/$b"
  log "staged $b -> $CPP_TREE/$b"
done

mkdir -p "$CPP_TREE/logs"
log "done — coordinator + proxy + matrix_config_service built."
log "Install them into the runtime bin dir with: bash ccc_scripts/yyyyy/install_cpp_binaries.sh"
