#!/usr/bin/env bash
set -euo pipefail

# ============================================================
# Build llama-server with CUDA for RTX 3080 Ti (compute 8.6)
# Optimized for cofiswarmdev / Matrix Swarm
# ============================================================

REPO_DIR="${LLAMA_CPP_DIR:-$HOME/llama.cpp}"
BUILD_DIR="${REPO_DIR}/build-cuda"
JOBS="${JOBS:-$(nproc)}"
CUDA_ARCH="86"          # RTX 3080 / 3080 Ti / 3090
INSTALL_BIN="${INSTALL_BIN:-$HOME/.local/bin}"

log()  { echo "==> $*"; }
err()  { echo "ERROR: $*" >&2; }
hint() { echo "$*" >&2; }
# The pinned commit + patches (llama-patches/), shared with llama.sh and
# install-linux-llama.sh; upgrading llama.cpp means moving that pin, not pulling.
# shellcheck source=llama-pin.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/llama-pin.sh"

if [[ ! -d "$REPO_DIR/.git" ]]; then
  # Treeless, not shallow: llama.cpp's build number is the commit count.
  log "Cloning llama.cpp (treeless) into $REPO_DIR"
  git clone --filter=tree:0 --no-checkout https://github.com/ggml-org/llama.cpp.git "$REPO_DIR" \
    || { err "git clone failed"; exit 1; }
  LLAMA_CLONED=1
fi
llama_pin "$REPO_DIR" || exit 1
llama_patch "$REPO_DIR" || exit 1

cd "$REPO_DIR"

echo "==> Configuring CMake (CUDA + Flash Attention)"
cmake -B "$BUILD_DIR" \
  -DCMAKE_BUILD_TYPE=Release \
  -DGGML_CUDA=ON \
  -DGGML_CUDA_FA=ON \
  -DCMAKE_CUDA_ARCHITECTURES="${CUDA_ARCH}" \
  -DLLAMA_CURL=ON \
  -DLLAMA_BUILD_SERVER=ON \
  -DBUILD_SHARED_LIBS=OFF \
  -DCMAKE_INSTALL_PREFIX="$HOME/.local"

echo "==> Building (jobs=$JOBS)"
cmake --build "$BUILD_DIR" --config Release -j"$JOBS" \
  --target llama-server llama-cli llama-bench

echo "==> Installing binaries to $INSTALL_BIN"
mkdir -p "$INSTALL_BIN"
cp -f "$BUILD_DIR/bin/llama-server" "$INSTALL_BIN/"
cp -f "$BUILD_DIR/bin/llama-cli"    "$INSTALL_BIN/" 2>/dev/null || true
cp -f "$BUILD_DIR/bin/llama-bench"  "$INSTALL_BIN/" 2>/dev/null || true

echo "==> Verifying CUDA devices"
"$INSTALL_BIN/llama-server" --list-devices

echo ""
echo "Build complete."
echo "  Binary : $INSTALL_BIN/llama-server"
echo "  Add to PATH if needed: export PATH=\"$INSTALL_BIN:\$PATH\""
