#!/usr/bin/env bash
# macos_deps.sh — third-party libraries for the shipped macOS build, built for
# MATRIX_MACOS_MIN. Homebrew only ships libraries for recent macOS releases, so
# libpq (and its openssl/krb5 chain) comes from conda-forge and prometheus-cpp
# is compiled here as a static library.
#
# Prints the prefix on stdout (everything else goes to stderr). The first run
# downloads; later runs reuse the prefix. Needs conda, cmake and git.
set -euo pipefail

log() { echo "[macos-deps] $*" >&2; }
err() { echo "[macos-deps] ERROR: $*" >&2; }

# shellcheck source=macos_target.sh
. "$(cd "$(dirname "$0")" && pwd)/macos_target.sh"
LIBPQ_PIN=18
PROM_TAG=v1.3.0   # keep in step with MATRIX_PROMETHEUS_TAG in CMakeLists.txt

PREFIX="$MATRIX_MACOS_DEPS_ROOT/macos-$MATRIX_MACOS_MIN-pq$LIBPQ_PIN-prom$PROM_TAG"
if [ -f "$PREFIX/.ready" ]; then echo "$PREFIX"; exit 0; fi

CONDA="${CONDA_EXE:-}"
[ -n "$CONDA" ] || CONDA="$(command -v conda || true)"
[ -n "$CONDA" ] || CONDA="$HOME/miniforge3/bin/conda"
[ -x "$CONDA" ] || { err "conda not found — install Miniforge, or set CONDA_EXE"; exit 1; }
for t in cmake git; do command -v "$t" >/dev/null 2>&1 || { err "$t not found"; exit 1; }; done

mkdir -p "$MATRIX_MACOS_DEPS_ROOT" \
  || { err "cannot create $MATRIX_MACOS_DEPS_ROOT — set MATRIX_MACOS_DEPS_ROOT to a writable path"; exit 1; }
rm -rf "$PREFIX"   # a run that stopped half-way

log "fetching libpq $LIBPQ_PIN from conda-forge (macOS >= $MATRIX_MACOS_MIN)…"
CONDA_OVERRIDE_OSX="$MATRIX_MACOS_MIN" "$CONDA" create -q -y -p "$PREFIX" \
  --platform osx-arm64 -c conda-forge --override-channels "libpq=$LIBPQ_PIN" >&2 \
  || { err "conda could not create $PREFIX"; exit 1; }

SRC="$PREFIX/src/prometheus-cpp"
log "building prometheus-cpp $PROM_TAG (static)…"
git clone -q --depth 1 --branch "$PROM_TAG" https://github.com/jupp0r/prometheus-cpp.git "$SRC" >&2 \
  || { err "git clone of prometheus-cpp failed"; exit 1; }
CXX_PATH="$(command -v "${MATRIX_CXX:-c++}")" || { err "C++ compiler not found"; exit 1; }
cmake -S "$SRC" -B "$SRC/build" \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER="$CXX_PATH" \
  -DCMAKE_OSX_DEPLOYMENT_TARGET="$MATRIX_MACOS_MIN" \
  -DCMAKE_INSTALL_PREFIX="$PREFIX" -DBUILD_SHARED_LIBS=OFF \
  -DENABLE_PULL=OFF -DENABLE_PUSH=OFF -DENABLE_COMPRESSION=OFF -DENABLE_TESTING=OFF >&2 \
  || { err "prometheus-cpp configure failed"; exit 1; }
cmake --build "$SRC/build" --parallel >&2 || { err "prometheus-cpp build failed"; exit 1; }
cmake --install "$SRC/build" >&2 || { err "prometheus-cpp install failed"; exit 1; }

# A static library leaves no dylib for bundle_native_libs.sh to find, so its
# notice is kept here for the bundler to copy.
mkdir -p "$PREFIX/static-licenses/prometheus-cpp"
cp "$SRC/LICENSE" "$PREFIX/static-licenses/prometheus-cpp/" \
  || { err "prometheus-cpp LICENSE missing"; exit 1; }
rm -rf "$SRC"

touch "$PREFIX/.ready"
log "ready: $PREFIX"
echo "$PREFIX"
