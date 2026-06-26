#!/bin/bash
# Install the freshly-built C++ binaries from the build tree
# (ccc_code/cpp/yyyyy/) into the runtime binary dir.
#
# build_cpp_binaries.sh emits coordinator/proxy/matrix_config_service into its
# own ROOT (the build tree). The launcher, however, runs them from the repo root
# (or $MATRIX_BIN_DIR). This script bridges that gap so `npm run build:bin`
# leaves a ready-to-run stack with no manual copy step.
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

# Destination defaults to the repo root; MATRIX_BIN_DIR overrides it. A relative
# MATRIX_BIN_DIR resolves against the repo root (matches launch.py).
DEST="${MATRIX_BIN_DIR:-$ROOT}"
case "$DEST" in
  /*) ;;                  # absolute — use as-is
  *)  DEST="$ROOT/$DEST" ;;
esac
mkdir -p "$DEST"

uname_s="$(uname -s)"
for name in coordinator proxy matrix_config_service; do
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
  if [ "$uname_s" = "Darwin" ]; then
    codesign --force --sign - "$DEST/$name"
  fi
  echo "[install-bin] installed $name -> $DEST/$name"
done

echo "[install-bin] done."
