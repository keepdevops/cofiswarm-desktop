#!/usr/bin/env bash
# MS-151: CMake build for the MLX embed spike (Darwin arm64 only).
# Builds the compute-layer MLX probe project (COMPUTE/cpp/yyyyy/cpp_core) and
# the local-only probes in TESTS/compute/cpp/probes/ into build/mlx_embed/.
#
# Usage:
#   bash ccc_scripts/build_mlx_embed.sh [--clean] [--n 1024]
#   MLX_PREFIX=/custom/path bash ccc_scripts/build_mlx_embed.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CPP_CORE="$ROOT/COMPUTE/cpp/yyyyy/cpp_core"
BUILD_DIR="$ROOT/build/mlx_embed"
PROBE="$BUILD_DIR/mlx_embed_probe"

# ── Strip WASM/WASI env vars that can poison the CMake compiler probe ─────────
# CFLAGS/LDFLAGS set to --target=wasm32-wasip1 (WASI SDK) break native builds.
unset CFLAGS CXXFLAGS LDFLAGS WASI_SYSROOT

# ── Platform check ────────────────────────────────────────────────────────────
if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "❌  MS-151 requires Darwin arm64 (Apple Silicon)." >&2
  echo "    Detected: $(uname -s)/$(uname -m)" >&2
  exit 1
fi

# ── Args ──────────────────────────────────────────────────────────────────────
CLEAN=0
PROBE_N=512
while [[ $# -gt 0 ]]; do
  case "$1" in
    --clean) CLEAN=1 ;;
    --n)     PROBE_N="$2"; shift ;;
    *) echo "Unknown arg: $1"; exit 1 ;;
  esac
  shift
done

# ── Resolve MLX prefix ────────────────────────────────────────────────────────
# shellcheck source=mlx-env.sh
. "$(dirname "$0")/mlx-env.sh"
if [[ -z "${MLX_PREFIX:-}" ]]; then
  CANDIDATES=()
  while IFS= read -r _cand; do
    [ -n "$_cand" ] && CANDIDATES+=("$_cand")
  done < <(mlx_env_candidates)
  unset _cand
  MLX_PREFIX=""
  for c in "${CANDIDATES[@]}"; do
    if [[ -f "$c/include/mlx/mlx.h" ]]; then
      MLX_PREFIX="$c"
      break
    fi
  done
  if [[ -z "$MLX_PREFIX" ]]; then
    echo "❌  Cannot find MLX installation. Set MLX_PREFIX=/path/to/mlx or" >&2
    echo "    activate the conda env that has mlx installed." >&2
    exit 1
  fi
fi
echo "MLX_PREFIX = $MLX_PREFIX"

# ── CMake configure + build ───────────────────────────────────────────────────
if [[ "$CLEAN" -eq 1 && -d "$BUILD_DIR" ]]; then
  echo "Cleaning $BUILD_DIR"
  rm -rf "$BUILD_DIR"
fi
mkdir -p "$BUILD_DIR"

[[ -f "$CPP_CORE/CMakeLists.txt" ]] || { echo "❌  MLX probe project not found at $CPP_CORE" >&2; exit 1; }
cmake -S "$CPP_CORE" -B "$BUILD_DIR" \
  -DCMAKE_BUILD_TYPE=Release \
  -DMLX_PREFIX="$MLX_PREFIX" \
  -DCMAKE_OSX_ARCHITECTURES=arm64

cmake --build "$BUILD_DIR" -j"$(sysctl -n hw.logicalcpu)"

# ── Fix dylib rpath: both libmlx.dylib copies use @rpath/libmlx.dylib as their
# install name.  CMake auto-prepends the link-time directory to rpath, so the
# wrong (older) copy wins.  Patch the probe binaries to use the absolute path
# of the site-packages copy which matches the mlx/core Python extension.
SITEPKG_LIB="$MLX_PREFIX/lib/python3.12/site-packages/mlx/lib/libmlx.dylib"
for BIN in "$BUILD_DIR/mlx_embed_probe" "$BUILD_DIR/mlx_generate_probe" "$BUILD_DIR/mlx_bench_probe" "$BUILD_DIR/mlx_registry_probe" "$BUILD_DIR/mlx_concurrency_probe"; do
  if [[ -f "$BIN" ]]; then
    if ! install_name_tool -change @rpath/libmlx.dylib "$SITEPKG_LIB" "$BIN"; then
      echo "❌  install_name_tool could not repoint libmlx in $(basename "$BIN") to $SITEPKG_LIB" >&2
      exit 1
    fi
    echo "patched rpath in $(basename "$BIN")"
  fi
done

echo ""
echo "Binary: $PROBE"
ls -lh "$PROBE"

# ── Run probe ────────────────────────────────────────────────────────────────
echo ""
echo "Running probe (n=$PROBE_N)…"
"$PROBE" "$PROBE_N"
