#!/bin/bash
# cofiswarm (c) Copyright 2026 coficube
#
# Compile a complete, runnable distribution into dist/:
#   web UI  +  native C++ binaries  +  Python sidecars  +  config  +  INSTALL.md
# One command; the result runs via `node bin/cofiswarm.mjs` (see dist/INSTALL.md).
#
# Usage:
#   bash scripts/build-dist.sh                  # build dist/
#   bash scripts/build-dist.sh --dist-tarball   # also emit matrix-<plat>-dist.tar.gz (the shippable distribution)
#   bash scripts/build-dist.sh --release-tarball # also emit dist/matrix-<plat>.tar.gz (binaries only; legacy)
# Both flags may be combined.
set -euo pipefail

# Repo root — robust to where this script is invoked from.
ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
cd "$ROOT"

# Dist tree lives outside the repo by default — a sibling of it, matching the
# cofiswarm-customer-test/ layout. Override with MATRIX_DIST_DIR.
DIST_DIR="${MATRIX_DIST_DIR:-$(dirname "$ROOT")/cofiswarm-dist/dist}"
DIST_PARENT="$(dirname "$DIST_DIR")"
export MATRIX_DIST_DIR="$DIST_DIR"
mkdir -p "$DIST_DIR"

# Stamped into the packed tarball's filename so successive builds don't clobber
# each other in $DIST_PARENT.
BUILD_STAMP="$(date +%Y-%m-%d_%H%M%S)"

# ── options ──────────────────────────────────────────────────────────────────
RELEASE_TARBALL=0   # binaries-only matrix-<plat>.tar.gz (legacy postinstall fetch)
DIST_TARBALL=0      # self-contained tarball of the whole dist/ tree (the deliverable)
for arg in "$@"; do
  case "$arg" in
    --release-tarball) RELEASE_TARBALL=1 ;;
    --dist-tarball)    DIST_TARBALL=1 ;;
    *) echo "[build-dist] unknown option: $arg (expected --dist-tarball / --release-tarball)" >&2; exit 2 ;;
  esac
done

VERSION="$(node -p "require('./package.json').version" 2>/dev/null || echo dev)"
echo "[build-dist] Cofiswarm/Matrix v${VERSION} — compiling distribution into $DIST_DIR"

# ── 1/4  Web UI ──────────────────────────────────────────────────────────────
echo "[build-dist] 1/4  building web UI (craco build)…"
# craco (not bare react-scripts) — craco.config.js remaps CRA's src/+public/ to
# the post-reorg ccc_ui/ tree, which react-scripts wouldn't find.
# node_modules/ is gitignored, so a fresh clone has no craco until `npm ci` runs;
# without this check npx only says "could not determine executable to run".
if [ ! -x node_modules/.bin/craco ]; then
  echo "[build-dist] node_modules missing (fresh clone?) — run 'npm ci' in $ROOT first" >&2
  exit 1
fi
REACT_APP_VERSION="$VERSION" npx --no-install craco build

# ── 2/4  Native C++ binaries ─────────────────────────────────────────────────
# The one native build — the same script and flags as `npm run build:bin` and
# brewctl's auto-rebuild, so dev runs the bytes that ship. No flag overrides
# here: a dist-only flag is exactly how dev and dist drifted apart before.
echo "[build-dist] 2/4  building C++ binaries…"
env -u MATRIX_MLX_NATIVE_COORD MATRIX_VERSION="$VERSION" \
  bash "$ROOT/ccc_scripts/yyyyy/build_cpp_cmake.sh"

# ── 3/4  Stage web + config + python + INSTALL.md ────────────────────────────
echo "[build-dist] 3/4  staging web + config + python…"
bash "$ROOT/ccc_scripts/xxxxx/stage-dist.sh"

# ── 4/4  Place the native binaries into dist/bin/ ────────────────────────────
# Into the dist tree AND the repo's own dist/bin, which brewctl and
# cofiswarm-desktop run from in dev — both from the one build above. The same
# installer as `npm run build:bin`: fails if a binary is missing, codesigns on
# macOS. Then prove the two are byte-identical and record the hashes.
echo "[build-dist] 4/4  placing binaries into $DIST_DIR/bin and $ROOT/dist/bin…"
MATRIX_BIN_DIR="$DIST_DIR/bin" bash "$ROOT/ccc_scripts/yyyyy/install_cpp_binaries.sh"
if [ "$DIST_DIR" != "$ROOT/dist" ]; then
  MATRIX_BIN_DIR="$ROOT/dist/bin" bash "$ROOT/ccc_scripts/yyyyy/install_cpp_binaries.sh"
fi
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
( cd "$DIST_DIR/bin" && sha256 coordinator proxy matrix_config_service > SHA256SUMS )
( cd "$ROOT/dist/bin" && sha256 -c "$DIST_DIR/bin/SHA256SUMS" >/dev/null ) \
  || { echo "[build-dist] FATAL: $ROOT/dist/bin differs from $DIST_DIR/bin" >&2; exit 1; }
cp "$DIST_DIR/bin/SHA256SUMS" "$ROOT/dist/bin/SHA256SUMS"
echo "[build-dist] binaries identical in dev and dist:"
sed 's/^/[build-dist]   /' "$DIST_DIR/bin/SHA256SUMS"

# ── Customer install overlay ─────────────────────────────────────────────────
# COFISWARM-INSTALL/ replaces the stock install.sh — removed first, so an
# install.sh shipped in the overlay survives. Empty overlay is fine (nullglob).
rm -f "$DIST_DIR/install.sh"
shopt -s nullglob dotglob
for item in "$ROOT/COFISWARM-INSTALL/"*; do
  cp -a "$item" "$DIST_DIR/"
done
shopt -u nullglob dotglob


DIST_GZ="$DIST_PARENT/dist-${BUILD_STAMP}.gz"
echo "[build-dist] packing $(basename "$DIST_GZ")…"
tar -czvf "$DIST_GZ" -C "$DIST_PARENT" "$(basename "$DIST_DIR")"

# Optional: emit the self-contained distribution tarball — the actual deliverable.
# Packs the whole dist/ tree so it extracts to dist/ (matching dist/INSTALL.md's
# `cd dist`). Excludes the machine-specific venv (install.sh rebuilds it) and any
# sibling tarballs left in dist/ from a previous run.
if [ "$DIST_TARBALL" = 1 ]; then
  PLAT="$(node -p 'process.platform + "-" + process.arch')"
  TAR="$DIST_PARENT/matrix-${PLAT}-dist-${BUILD_STAMP}.tar.gz"
  tar -czf "$TAR" -C "$DIST_PARENT" \
    --exclude='dist/python/.venv' \
    --exclude='dist/matrix-*.tar.gz' \
    --exclude='dist/matrix-*.tar.gz.sha256' \
    "$(basename "$DIST_DIR")"
  ( cd "$(dirname "$TAR")" && shasum -a 256 "$(basename "$TAR")" > "$(basename "$TAR").sha256" )
  echo "[build-dist] dist tarball: $TAR (+ .sha256)"
fi

# Optional: emit the binary tarball that scripts/postinstall.mjs expects (for a
# GitHub release). Extracted with --strip-components=1, so wrap in a top dir.
if [ "$RELEASE_TARBALL" = 1 ]; then
  PLAT="$(node -p 'process.platform + "-" + process.arch')"
  TAR="$DIST_DIR/matrix-${PLAT}.tar.gz"
  TMP="$(mktemp -d)"; mkdir -p "$TMP/matrix-${PLAT}/bin"
  cp "$DIST_DIR/bin/"* "$TMP/matrix-${PLAT}/bin/"
  tar -czf "$TAR" -C "$TMP" "matrix-${PLAT}"
  ( cd "$(dirname "$TAR")" && shasum -a 256 "$(basename "$TAR")" > "$(basename "$TAR").sha256" )
  rm -rf "$TMP"
  echo "[build-dist] release tarball: $TAR (+ .sha256)"
fi

echo "[build-dist] done — $DIST_DIR is ready.  Set up + run:  cd $DIST_DIR && bash install.sh && node cofiswarm.mjs"
echo "[build-dist] (install.sh handles chmod + the optional Python venv; use --no-python to skip it)"
echo "[build-dist] (re-run with --dist-tarball to emit the shippable matrix-<plat>-dist-<timestamp>.tar.gz)"
