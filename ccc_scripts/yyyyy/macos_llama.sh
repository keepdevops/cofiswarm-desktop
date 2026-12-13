#!/usr/bin/env bash
# macos_llama.sh — the llama-server that ships in the macOS package: the pinned,
# patched llama.cpp (llama-pin.sh), static, Metal, built for MATRIX_MACOS_MIN.
#
# Unlike llama.sh (a developer's own tree under the install root) this one must
# run on every Apple Silicon Mac, so GGML_NATIVE is off: a binary tuned to the
# build machine's CPU dies with "illegal instruction" on an older chip.
#
# Prints the binary's path on stdout (everything else goes to stderr). Cached per
# llama.cpp commit and floor under MATRIX_MACOS_DEPS_ROOT.
set -euo pipefail

log()  { echo "[macos-llama] $*" >&2; }
err()  { echo "[macos-llama] ERROR: $*" >&2; }
hint() { echo "$*" >&2; }

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=macos_target.sh
. "$HERE/macos_target.sh"
# shellcheck source=../llama-pin.sh
. "$HERE/../llama-pin.sh"

[ -n "$LLAMA_REF" ] || { err "no llama.cpp commit in $LLAMA_PATCH_DIR/llama-ref"; exit 1; }
# The patches and this script's flags are part of what is built, so of the cache key.
PATCH_KEY="$(cat "$LLAMA_PATCH_DIR"/*.patch "$HERE/macos_llama.sh" | shasum -a 256 | cut -c1-8)"
OUT="$MATRIX_MACOS_DEPS_ROOT/llama-${LLAMA_REF:0:9}-$PATCH_KEY-macos$MATRIX_MACOS_MIN"
if [ -f "$OUT/.ready" ]; then echo "$OUT/llama-server"; exit 0; fi

for t in cmake git; do command -v "$t" >/dev/null 2>&1 || { err "$t not found"; exit 1; }; done
rm -rf "$OUT"   # a run that stopped half-way
mkdir -p "$OUT/licenses" || { err "cannot create $OUT"; exit 1; }
SRC="$OUT/src"

log "cloning llama.cpp (treeless)…"
git clone -q --filter=tree:0 --no-checkout https://github.com/ggml-org/llama.cpp.git "$SRC" >&2 \
  || { err "git clone failed"; exit 1; }
LLAMA_CLONED=1
log() { echo "[macos-llama] $*" >&2; }
llama_pin "$SRC" >&2 || exit 1
llama_patch "$SRC" >&2 || exit 1

log "building (static, Metal, macOS >= $MATRIX_MACOS_MIN; several minutes)…"
(
  # conda shells set CC and friends; the shipped build uses Apple's clang.
  unset CC CXX CFLAGS CXXFLAGS LDFLAGS SDKROOT CPATH CONDA_PREFIX
  cmake -S "$SRC" -B "$SRC/build" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_C_COMPILER="$(xcrun -find clang)" -DCMAKE_CXX_COMPILER="$(xcrun -find clang++)" \
    -DCMAKE_OSX_DEPLOYMENT_TARGET="$MATRIX_MACOS_MIN" -DCMAKE_OSX_ARCHITECTURES=arm64 \
    -DCMAKE_IGNORE_PREFIX_PATH=/opt/homebrew \
    -DGGML_NATIVE=OFF -DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON -DGGML_OPENMP=OFF \
    -DBUILD_SHARED_LIBS=OFF -DLLAMA_CURL=OFF -DLLAMA_OPENSSL=OFF \
    -DLLAMA_BUILD_SERVER=ON -DLLAMA_BUILD_TESTS=OFF \
    -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF >&2   # this app has its own UI
  cmake --build "$SRC/build" --target llama-server -j "$(sysctl -n hw.logicalcpu)" >&2
) || { err "llama.cpp build failed"; exit 1; }

cp "$SRC/build/bin/llama-server" "$OUT/llama-server" || { err "llama-server was not built"; exit 1; }
cp "$SRC/LICENSE" "$OUT/licenses/LICENSE" || { err "llama.cpp LICENSE missing"; exit 1; }
if [ -d "$SRC/licenses" ]; then cp "$SRC/licenses"/* "$OUT/licenses/" || { err "cannot copy vendored licenses"; exit 1; }; fi
rm -rf "$SRC"
touch "$OUT/.ready"
log "ready: $OUT/llama-server"
echo "$OUT/llama-server"
