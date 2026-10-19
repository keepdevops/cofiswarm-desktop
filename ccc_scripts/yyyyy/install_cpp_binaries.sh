#!/bin/bash
# Install the freshly-built C++ binaries from the build tree
# (ccc_code/cpp/yyyyy/) into the runtime binary dir.
#
# build_cpp_binaries.sh emits coordinator/proxy/matrix_config_service into its
# own ROOT (the build tree). Both launchers run them from dist/bin/ — the shipped
# layout, which dev follows: cofiswarm-desktop.mjs always, brewctl unless
# $MATRIX_BIN_DIR overrides it. This script bridges that gap so `npm run build:bin`
# and build-dist.sh leave a ready-to-run stack with no manual copy step.
#
# Third-party libraries are bundled into $DEST/lib by bundle_native_libs.sh so
# the binaries carry no absolute paths to the build host's Homebrew.
#
# macOS: each binary is ad-hoc codesigned — an unsigned coordinator/proxy is
# SIGKILLed on arm64 with "Code Signature Invalid".
set -euo pipefail

# Repo root = nearest ancestor with package.json (robust to invocation cwd).
ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
if [ ! -f "$ROOT/package.json" ]; then
  echo "[install-bin] could not locate repo root (no package.json found)" >&2
  exit 1
fi

SRC="$ROOT/ccc_code/cpp/yyyyy"

# Destination defaults to dist/bin (the shipped layout); MATRIX_BIN_DIR overrides
# it. A relative MATRIX_BIN_DIR resolves against the repo root (matches launch.py).
DEST="${MATRIX_BIN_DIR:-$ROOT/dist/bin}"
case "$DEST" in
  /*) ;;                  # absolute — use as-is
  *)  DEST="$ROOT/$DEST" ;;
esac
mkdir -p "$DEST"

BINARIES=(coordinator proxy matrix_config_service)
for name in "${BINARIES[@]}"; do
  built="$SRC/$name"
  if [ ! -f "$built" ]; then
    echo "[install-bin] FATAL: $built not found — run the build first" >&2
    exit 2
  fi
  # Skip the copy when DEST already IS the build tree.
  if [ "$built" -ef "$DEST/$name" ] 2>/dev/null; then
    :
  else
    cp -f "$built" "$DEST/$name"
  fi
done

# Copy third-party dylibs into $DEST/lib and point the binaries at them
# relatively, so dist/ runs on a machine without the build host's Homebrew.
bash "$(dirname "$0")/bundle_native_libs.sh" "$DEST" "${BINARIES[@]}"

# Sign last — bundling rewrites load commands, which invalidates a signature.
uname_s="$(uname -s)"
for name in "${BINARIES[@]}"; do
  if [ "$uname_s" = "Darwin" ]; then
    codesign --force --sign - "$DEST/$name"
  fi
  echo "[install-bin] installed $name -> $DEST/$name"
done

ls -la "$DEST"
echo "[install-bin] done."
