#!/usr/bin/env bash
# build_cpp_cmake.sh — CMake front-end for the Matrix native binaries.
#
# CMake alternative to build_cpp_binaries.sh (the shipped build, which
# `npm run build:bin` and build-dist.sh use). Configures + builds in
# parallel, then stages coordinator / proxy into the
# yyyyy tree root, which is where install_cpp_binaries.sh expects to find them.
# Run via `npm run build:bin:cmake`.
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

CPP_TREE="$ROOT/COMPUTE/cpp/yyyyy"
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

command -v cmake >/dev/null 2>&1 || { err "cmake not found. Install it: apt install cmake | dnf install cmake | brew install cmake"; exit 1; }

# Ninja when available (parallel + fast incremental); fall back to Makefiles.
GEN_ARGS=()
if command -v ninja >/dev/null 2>&1; then
  GEN_ARGS=(-G Ninja)
else
  log "ninja not found — falling back to Unix Makefiles (slower). Install ninja for faster builds."
fi

[ "$DO_CLEAN" -eq 1 ] && { log "removing $BUILD_DIR"; rm -rf "$BUILD_DIR"; }

# Same compiler rule as build_cpp_binaries.sh (the shipped build): MATRIX_CC /
# MATRIX_CXX when set, else plain cc / c++ on PATH — never CC/CXX from the
# environment (conda's mlx-env sets CC=Homebrew clang, so a CMake build in that
# shell compiled C with a different compiler than the shipped build). Changing
# compiler on an existing build dir needs --clean.
CC_PATH="$(command -v "${MATRIX_CC:-cc}")"   || { err "C compiler not found: ${MATRIX_CC:-cc}"; exit 1; }
CXX_PATH="$(command -v "${MATRIX_CXX:-c++}")" || { err "C++ compiler not found: ${MATRIX_CXX:-c++}"; exit 1; }
log "compilers: $CXX_PATH — $("$CXX_PATH" --version 2>&1 | head -1)"

# Same switch, same default as build_cpp_binaries.sh (the shipped build).
NATIVE_COORD=ON
[ "${MATRIX_MLX_NATIVE_COORD:-1}" = "1" ] || NATIVE_COORD=OFF

# macOS: build for the shipped floor, against libraries built for it.
MACOS_ARGS=()
if [ "$(uname -s)" = Darwin ]; then
  # shellcheck source=macos_target.sh
  . "$ROOT/ccc_scripts/yyyyy/macos_target.sh"
  MACOS_DEPS="$(bash "$ROOT/ccc_scripts/yyyyy/macos_deps.sh")" || { err "macos_deps.sh failed"; exit 1; }
  export PKG_CONFIG_LIBDIR="$MACOS_DEPS/lib/pkgconfig"
  MACOS_ARGS=(-DCMAKE_OSX_DEPLOYMENT_TARGET="$MATRIX_MACOS_MIN"
              -DCMAKE_PREFIX_PATH="$MACOS_DEPS"
              -DCMAKE_IGNORE_PREFIX_PATH=/opt/homebrew
              -DCMAKE_BUILD_RPATH="$MACOS_DEPS/lib")
  log "macOS floor: $MATRIX_MACOS_MIN — libraries from $MACOS_DEPS"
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
  -DMATRIX_SANITIZE_ADDRESS="$SANITIZE" \
  -DMATRIX_FETCH_PROMETHEUS="$FETCH_PROM" \
  -DMATRIX_MLX_NATIVE_COORD="$NATIVE_COORD" \
  ${MACOS_ARGS[@]+"${MACOS_ARGS[@]}"} \
  ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"} \
  || { err "cmake configure failed — see the output above for the missing dependency."; exit 1; }

JOBS="$( (command -v nproc >/dev/null 2>&1 && nproc) \
      || (command -v sysctl >/dev/null 2>&1 && sysctl -n hw.ncpu) \
      || echo 2 )"
log "building with $JOBS parallel jobs…"
cmake --build "$BUILD_DIR" --parallel "$JOBS" \
  || { err "build failed — see the output above."; exit 1; }

# Stage into the cpp tree root so install_cpp_binaries.sh finds the binaries
# exactly where the bash build (build_cpp_binaries.sh) leaves them.
for b in coordinator proxy; do
  built="$BUILD_DIR/$b"
  [ -f "$built" ] || { err "expected binary not produced: $built"; exit 1; }
  cp -f "$built" "$CPP_TREE/$b"
  log "staged $b -> $CPP_TREE/$b"
done

mkdir -p "$CPP_TREE/logs"
log "done — coordinator + proxy built."
log "Install them into the runtime bin dir with: bash ccc_scripts/yyyyy/install_cpp_binaries.sh"
