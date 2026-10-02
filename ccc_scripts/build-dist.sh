#!/bin/bash
# Compile a complete, runnable distribution into dist/:
#   web UI  +  native C++ binaries  +  Python sidecars  +  config  +  INSTALL.md
# One command; the result runs via `node dist/cofiswarm-desktop.mjs` (see dist/INSTALL.md).
# This is the reference build: `npm run build:bin` produces the same binaries into
# the same dist/bin/, so dev runs what ships.
#
# Usage:
#   bash ccc_scripts/build-dist.sh                  # build dist/
#   bash ccc_scripts/build-dist.sh --dist-tarball   # also emit cofiswarm-desktop-<plat>-dist-<stamp>.tar.gz (the shippable distribution)
#   bash ccc_scripts/build-dist.sh --release-tarball # also emit dist/cofiswarm-desktop-<plat>-<stamp>.tar.gz (binaries only; legacy)
# <stamp> is the build's UTC date+time, YYYYMMDD-HHMMSSZ — one per run, shared by both.
# Both flags may be combined.
set -euo pipefail

# Repo root — robust to where this script is invoked from.
ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
cd "$ROOT"

# ── options ──────────────────────────────────────────────────────────────────
RELEASE_TARBALL=0   # binaries-only cofiswarm-desktop-<plat>-<stamp>.tar.gz (legacy)
DIST_TARBALL=0      # self-contained tarball of the whole dist/ tree (the deliverable)
for arg in "$@"; do
  case "$arg" in
    --release-tarball) RELEASE_TARBALL=1 ;;
    --dist-tarball)    DIST_TARBALL=1 ;;
    *) echo "[build-dist] unknown option: $arg (expected --dist-tarball / --release-tarball)" >&2; exit 2 ;;
  esac
done

VERSION="$(node -p "require('./package.json').version" 2>/dev/null || echo dev)"
# Taken once, at start, so every tarball from this run carries the same stamp.
STAMP="$(date -u +%Y%m%d-%H%M%SZ)"
echo "[build-dist] Cofiswarm/Matrix v${VERSION} — compiling distribution into dist/"

# ── 1/4  Web UI ──────────────────────────────────────────────────────────────
echo "[build-dist] 1/4  building web UI (craco build)…"
# craco (not bare react-scripts) — craco.config.js remaps CRA's src/+public/ to
# the post-reorg ccc_ui/ tree, which react-scripts wouldn't find.
REACT_APP_VERSION="$VERSION" npx --no-install craco build

# ── 2/4  Native C++ binaries ─────────────────────────────────────────────────
# build_cpp_binaries.sh derives ROOT from its own dir/.. — run it from a temp
# subdir of the yyyyy tree so ROOT lands on yyyyy and the outputs go there
# (leaving the repo-root binaries untouched).
echo "[build-dist] 2/4  building C++ binaries (MATRIX_MLX_NATIVE_COORD=1)…"
# Post-reorg the cpp tree lives under ccc_code/cpp/yyyyy (was $ROOT/yyyyy).
CPP_TREE="$ROOT/ccc_code/cpp/yyyyy"
BUILD_TMP="$CPP_TREE/_distbuild"
mkdir -p "$BUILD_TMP"
cp "$ROOT/ccc_scripts/yyyyy/build_cpp_binaries.sh" "$BUILD_TMP/"
( cd "$BUILD_TMP" && MATRIX_MLX_NATIVE_COORD=1 bash build_cpp_binaries.sh )
rm -rf "$BUILD_TMP"

# ── 3/4  Stage web + config + python + INSTALL.md ────────────────────────────
echo "[build-dist] 3/4  staging web + config + python…"
bash "$ROOT/ccc_scripts/xxxxx/stage-dist.sh"

# ── 4/4  Place the native binaries into dist/bin/ ────────────────────────────
echo "[build-dist] 4/4  placing binaries into dist/bin/…"
# Same installer as `npm run build:bin`: exits non-zero if any binary is missing,
# and ad-hoc codesigns on macOS. Pinned to dist/bin regardless of the caller's env.
MATRIX_BIN_DIR="$ROOT/dist/bin" bash "$ROOT/ccc_scripts/yyyyy/install_cpp_binaries.sh"

# Optional: emit the self-contained distribution tarball — the actual deliverable.
# Packs the whole dist/ tree so it extracts to dist/ (matching dist/INSTALL.md's
# `cd dist`). Excludes the machine-specific venv (install.sh rebuilds it) and any
# sibling tarballs left in dist/ from a previous run.
if [ "$DIST_TARBALL" = 1 ]; then
  PLAT="$(node -p 'process.platform + "-" + process.arch')"
  TAR="$ROOT/cofiswarm-desktop-${PLAT}-dist-${STAMP}.tar.gz"
  tar -czf "$TAR" -C "$ROOT" \
    --exclude='dist/python/.venv' \
    --exclude='dist/cofiswarm-desktop-*.tar.gz' \
    --exclude='dist/cofiswarm-desktop-*.tar.gz.sha256' \
    dist
  ( cd "$(dirname "$TAR")" && shasum -a 256 "$(basename "$TAR")" > "$(basename "$TAR").sha256" )
  echo "[build-dist] dist tarball: $TAR (+ .sha256)"
fi

# Optional, legacy: a binaries-only tarball. postinstall.mjs no longer downloads
# release assets (the dist tarball is the deliverable); kept for manual use.
# Wrapped in a top dir so it extracts with --strip-components=1.
if [ "$RELEASE_TARBALL" = 1 ]; then
  PLAT="$(node -p 'process.platform + "-" + process.arch')"
  TAR="$ROOT/dist/cofiswarm-desktop-${PLAT}-${STAMP}.tar.gz"
  TMP="$(mktemp -d)"; mkdir -p "$TMP/cofiswarm-desktop-${PLAT}/bin"
  cp "$ROOT/dist/bin/"* "$TMP/cofiswarm-desktop-${PLAT}/bin/"
  tar -czf "$TAR" -C "$TMP" "cofiswarm-desktop-${PLAT}"
  ( cd "$(dirname "$TAR")" && shasum -a 256 "$(basename "$TAR")" > "$(basename "$TAR").sha256" )
  rm -rf "$TMP"
  echo "[build-dist] release tarball: $TAR (+ .sha256)"
fi

echo "[build-dist] done — dist/ is ready.  Set up + run:  cd dist && bash install.sh && node cofiswarm-desktop.mjs"
echo "[build-dist] (install.sh handles chmod + the optional Python venv; use --no-python to skip it)"
echo "[build-dist] (re-run with --dist-tarball to emit the shippable cofiswarm-desktop-<plat>-dist-<stamp>.tar.gz)"
