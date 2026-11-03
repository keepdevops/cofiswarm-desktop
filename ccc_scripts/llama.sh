#!/bin/bash
# llama.sh — build llama.cpp (Metal) for Apple Silicon into the install tree.
#
#   bash ccc_scripts/llama.sh            # clone if absent, pin, patch, build
#
# Builds ${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/llama.cpp, the tree the
# default MATRIX_LLAMA_SERVER names (llama-bin.sh), cloning it if absent.
# The source is the commit pinned in llama-patches/llama-ref with the patches
# beside it applied (llama-pin.sh, shared with the Linux installer); upgrading
# llama.cpp means moving that pin, not pulling.
# The result is a STATIC llama-server (-DBUILD_SHARED_LIBS=OFF): libllama and
# libggml are linked in and the Metal shaders embedded, so the binary has no
# build-tree LC_RPATH and still runs after the tree moves or the file is copied.
#
# macOS only: the Linux builders are install-linux.sh (install-linux-llama.sh)
# and build-llama-cuda.sh.
#
# Stop the stack first (cofiswarm-3-down.sh): the build directory is replaced.
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
    echo "llama.sh builds llama.cpp for macOS only (this host is $(uname -s))." >&2
    echo "On Linux use ./ccc_scripts/install-linux.sh or ./ccc_scripts/build-llama-cuda.sh." >&2
    exit 1
fi

for arg in "$@"; do
    case "$arg" in
        --pull)    echo "❌ --pull is gone: llama.cpp is pinned in ccc_scripts/llama-patches/llama-ref." >&2
                   echo "   To upgrade, move the pin (see llama-pin.sh), then re-run llama.sh." >&2
                   exit 1 ;;
        -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
        *)         echo "❌ unknown argument: $arg" >&2; exit 1 ;;
    esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=llama-bin.sh
. "$SCRIPT_DIR/llama-bin.sh"
# Ignore MATRIX_LLAMA_SERVER: this script creates the tree the default names.
LLAMA_BIN="$(MATRIX_LLAMA_SERVER='' default_llama_server)"
log()  { echo "$*"; }
err()  { echo "❌ $*" >&2; }
hint() { echo "$*" >&2; }
# shellcheck source=llama-pin.sh
. "$SCRIPT_DIR/llama-pin.sh"
# .../llama.cpp/build/bin/llama-server -> .../llama.cpp
LLAMA_DIR="$(dirname "$(dirname "$(dirname "$LLAMA_BIN")")")"
case "$LLAMA_DIR" in
    */llama.cpp) ;;
    *) echo "❌ unexpected llama-server path $LLAMA_BIN — refusing to guess the source tree." >&2
       exit 1 ;;
esac

# Only the llama.cpp tree itself is ever chowned — never its parent.
PARENT="$(dirname "$LLAMA_DIR")"
if [ ! -d "$PARENT" ]; then
    echo "🔧 creating $PARENT (needs sudo once)…"
    sudo mkdir -p "$PARENT" && sudo chown "$USER:staff" "$PARENT" \
        || { echo "❌ could not create $PARENT" >&2; exit 1; }
fi
if [ -d "$LLAMA_DIR" ] && [ ! -w "$LLAMA_DIR" ]; then
    echo "🔧 $LLAMA_DIR is not writable by $USER — taking ownership of that tree only…"
    sudo chown -R "$USER:staff" "$LLAMA_DIR" \
        || { echo "❌ could not chown $LLAMA_DIR" >&2; exit 1; }
fi

# === Environment cleanup: conda (vllm-env) sets CC to Homebrew llvm ===
unset CC CXX CMAKE_C_COMPILER CMAKE_CXX_COMPILER CFLAGS CXXFLAGS LDFLAGS SDKROOT CPATH CONDA_PREFIX
CC="$(xcrun -find clang)"; CXX="$(xcrun -find clang++)"
export CC CXX
echo "Using compiler: $CC"

# === Source ===
if [ ! -d "$LLAMA_DIR" ]; then
    # Treeless, not shallow: llama.cpp's build number is the commit count.
    echo "📥 cloning llama.cpp (treeless) into $LLAMA_DIR…"
    git clone --filter=tree:0 --no-checkout https://github.com/ggml-org/llama.cpp.git "$LLAMA_DIR" \
        || { echo "❌ git clone failed" >&2; exit 1; }
    LLAMA_CLONED=1
elif [ ! -d "$LLAMA_DIR/.git" ]; then
    echo "❌ $LLAMA_DIR exists but is not a git checkout — move it aside and re-run." >&2
    exit 1
fi
llama_pin "$LLAMA_DIR" || exit 1
llama_patch "$LLAMA_DIR" || exit 1
echo "📁 building $LLAMA_DIR at $(git -C "$LLAMA_DIR" log -1 --format='%h %cs')"

# === Build ===
cd "$LLAMA_DIR"
echo "🔨 configuring (Metal, static)…"
rm -rf build
cmake -B build \
    -DCMAKE_BUILD_TYPE=Release \
    -DGGML_METAL=ON \
    -DGGML_METAL_EMBED_LIBRARY=ON \
    -DBUILD_SHARED_LIBS=OFF \
    -DLLAMA_CURL=ON \
    -DLLAMA_BUILD_SERVER=ON \
    -DLLAMA_BUILD_TESTS=OFF \
    -DCMAKE_OSX_ARCHITECTURES=arm64 \
    -DCMAKE_C_COMPILER="$CC" \
    -DCMAKE_CXX_COMPILER="$CXX" \
    || { echo "❌ CMake configure failed. Try: conda deactivate" >&2; exit 1; }

echo "🔨 building (3-8 minutes)…"
cmake --build build --config Release -j "$(sysctl -n hw.logicalcpu)" \
    || { echo "❌ build failed — see the output above." >&2; exit 1; }

# === Verify: present, self-contained, and it loads ===
[ -x "$LLAMA_BIN" ] || { echo "❌ build finished but $LLAMA_BIN is missing" >&2; exit 1; }
if otool -l "$LLAMA_BIN" | grep -q 'cmd LC_RPATH'; then
    echo "⚠️  $LLAMA_BIN still carries an LC_RPATH — it is not self-contained:" >&2
    otool -l "$LLAMA_BIN" | grep -A2 'cmd LC_RPATH' | grep ' path ' >&2
fi
"$LLAMA_BIN" --version >/dev/null 2>&1 || { echo "❌ $LLAMA_BIN does not run" >&2; exit 1; }

echo "🎉 built $LLAMA_BIN"
"$LLAMA_BIN" --version 2>&1 | head -1
