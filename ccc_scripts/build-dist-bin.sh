#!/bin/bash
# build-dist-bin.sh — recompile every native binary from scratch into dist/bin/.
#
# Clean-builds coordinator and proxy (no tests), installs
# them into dist/bin/ with their third-party dylibs bundled into dist/bin/lib/
# (bundle_native_libs.sh), then checks the result is complete, built for this
# host's CPU, signed (macOS) and free of absolute Homebrew paths.
# build-dist.sh calls this for its binaries step; it also runs on its own.
#
# Usage:
#   bash ccc_scripts/build-dist-bin.sh           # CMake build (default)
#   bash ccc_scripts/build-dist-bin.sh --bash    # the plain-shell build_cpp_binaries.sh
#   bash ccc_scripts/build-dist-bin.sh -h
set -euo pipefail

log() { echo "[build-dist-bin] $*"; }
err() { echo "[build-dist-bin] ERROR: $*" >&2; }

ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
[ -f "$ROOT/package.json" ] || { err "could not locate repo root (no package.json above $0)"; exit 1; }

BUILDER=cmake
for arg in "$@"; do
  case "$arg" in
    --bash)    BUILDER=bash ;;
    --cmake)   BUILDER=cmake ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) err "unknown option: $arg (expected --cmake / --bash)"; exit 2 ;;
  esac
done

case "$(uname -s)/$(uname -m)" in
  Darwin/arm64|Linux/x86_64|Linux/aarch64|Linux/arm64) ;;
  Darwin/x86_64) err "Intel macOS is unsupported"; exit 1 ;;
  *) err "unsupported host: $(uname -s)/$(uname -m)"; exit 1 ;;
esac

CPP_TREE="$ROOT/COMPUTE/cpp/yyyyy"
DEST="$ROOT/dist/bin"
BINARIES=(coordinator proxy)

# Reproducible: the compiler reads __DATE__/__TIME__ (the coordinator's
# /api/version "built") from SOURCE_DATE_EPOCH instead of the wall clock, so the
# same commit yields byte-identical binaries. Defaults to the commit's time.
if [ -z "${SOURCE_DATE_EPOCH:-}" ]; then
  SOURCE_DATE_EPOCH="$(git -C "$ROOT" log -1 --format=%ct)" \
    || { err "cannot read the commit time for SOURCE_DATE_EPOCH (not a git checkout?)"; exit 1; }
fi
export SOURCE_DATE_EPOCH
log "SOURCE_DATE_EPOCH=$SOURCE_DATE_EPOCH"

# Clear the staged copies so a failed build can never install a stale binary.
for b in "${BINARIES[@]}"; do rm -f "$CPP_TREE/$b"; done

if [ "$BUILDER" = cmake ]; then
  log "clean CMake build…"
  MATRIX_MLX_NATIVE_COORD=1 bash "$ROOT/ccc_scripts/yyyyy/build_cpp_cmake.sh" --clean
else
  # build_cpp_binaries.sh takes ROOT from its own dir/.., so it must run from a
  # copy one level inside the cpp tree. It recompiles every source each run.
  log "plain-shell build…"
  BUILD_TMP="$CPP_TREE/_distbuild"
  rm -rf "$BUILD_TMP" "$CPP_TREE/build"
  mkdir -p "$BUILD_TMP"
  cp "$ROOT/ccc_scripts/yyyyy/build_cpp_binaries.sh" "$BUILD_TMP/"
  ( cd "$BUILD_TMP" && MATRIX_MLX_NATIVE_COORD=1 bash build_cpp_binaries.sh )
  rm -rf "$BUILD_TMP"
fi

# Replace dist/bin wholesale: nothing from an earlier build may linger there.
rm -rf "$DEST"
MATRIX_BIN_DIR="$DEST" bash "$ROOT/ccc_scripts/yyyyy/install_cpp_binaries.sh"

# macOS ships its model server too, so nobody has to compile llama.cpp.
if [ "$(uname -s)" = Darwin ]; then
  LLAMA="$(bash "$ROOT/ccc_scripts/yyyyy/macos_llama.sh")" || { err "llama-server build failed"; exit 1; }
  cp "$LLAMA" "$DEST/llama-server"
  codesign --force --sign - "$DEST/llama-server"
  mkdir -p "$DEST/lib/licenses/llama.cpp"
  cp "$(dirname "$LLAMA")/licenses/"* "$DEST/lib/licenses/llama.cpp/"
fi

# ── verify ───────────────────────────────────────────────────────────────────
case "$(uname -m)" in x86_64) want=x86-64 ;; arm64|aarch64) want='arm64|aarch64' ;; esac
bad=0
for b in "${BINARIES[@]}"; do
  f="$DEST/$b"
  [ -x "$f" ] || { err "$b missing from $DEST"; bad=1; continue; }
  file "$f" | grep -Eq "$want" || { err "$b is not built for $(uname -m): $(file -b "$f")"; bad=1; }
  if [ "$(uname -s)" = Darwin ]; then
    codesign -v "$f" || { err "$b signature invalid"; bad=1; }
    if otool -L "$f" | grep -q /opt/homebrew; then err "$b still links /opt/homebrew"; bad=1; fi
  fi
done
[ $bad -eq 0 ] || { err "dist/bin is not shippable — see above"; exit 1; }

ls -la "$DEST"
[ -d "$DEST/lib" ] && ls -la "$DEST/lib"
log "done — ${BINARIES[*]} rebuilt into $DEST ($BUILDER build)."
