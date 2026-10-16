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

echo "==> Cloning / updating llama.cpp"
if [[ ! -d "$REPO_DIR/.git" ]]; then
  git clone --depth 1 https://github.com/ggml-org/llama.cpp.git "$REPO_DIR"
else
  git -C "$REPO_DIR" pull --ff-only || true
fi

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
