#!/bin/bash
# verify-dist.sh — refuse a dist/ that is incomplete or carries anything that
# must not ship. build-dist.sh runs it last; it also runs on its own:
#   bash ccc_scripts/verify-dist.sh [DIST_DIR]
#
# Checks: every required file present; config JSON parses; nothing test-related,
# no source maps, per-machine markers, caches, or repo-only licensing tooling;
# no text file names the build host's repo path; on macOS no binary or bundled
# dylib links an absolute non-system path or needs a newer macOS than
# MATRIX_MACOS_MIN; every file SHA256SUMS lists still
# matches, once build-dist.sh has written it. dist/python/.venv (created on the
# target by install.sh) is ignored.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
DIST="${1:-$ROOT/dist}"
[ -d "$DIST" ] || { echo "[verify-dist] ERROR: $DIST does not exist" >&2; exit 1; }

# shellcheck source=yyyyy/macos_target.sh
. "$ROOT/ccc_scripts/yyyyy/macos_target.sh"

fail=0
bad() { echo "[verify-dist] FAIL: $*" >&2; fail=1; }

# ── required ─────────────────────────────────────────────────────────────────
for f in bin/coordinator bin/proxy \
         web/index.html config/default.json \
         config/stack-defaults.json python/requirements.txt \
         python/scripts/rag-ingest-server.py python/cari_store/__init__.py \
         cofiswarm-desktop.mjs stack-ports.mjs cofiswarm-desktop-uninstall.mjs \
         cli-args.mjs models.mjs models-cmd.mjs models-fit.mjs embed-server.mjs \
         coordinator-watch.mjs macos-floor.mjs engine-env.mjs models-mlx.mjs \
         scripts/mlx-models.sh scripts/mlx-env.sh \
         python/config/model-catalog.json \
         scripts/models_hf.sh scripts/model_catalog.py scripts/model-dir.sh scripts/stack-defaults.sh \
         scripts/gguf-to-mlx.py scripts/gguf_mlx_map.py \
         docker/pgvector/Dockerfile docker/pgvector/docker-compose.yml \
         install.sh INSTALL.md LICENSE.md NOTICE BUILD_INFO.json; do
  [ -e "$DIST/$f" ] || bad "missing $f"
done
for m in "$ROOT"/DATA/migrations/rag/*.sql; do
  [ -e "$DIST/python/migrations/rag/$(basename "$m")" ] \
    || bad "missing python/migrations/rag/$(basename "$m")"
done
for b in coordinator proxy; do
  [ -x "$DIST/bin/$b" ] || bad "bin/$b is not executable"
done
for j in "$DIST"/config/*.json "$DIST/BUILD_INFO.json"; do
  [ -f "$j" ] || continue
  python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$j" 2>/dev/null \
    || bad "invalid JSON: ${j#$DIST/}"
done

# The CLI's "please upgrade" floor must be the one the binaries are built for.
cli_min="$(sed -nE "s/^export const MIN_MACOS = '([^']+)';/\1/p" "$DIST/macos-floor.mjs" 2>/dev/null || true)"
[ "$cli_min" = "$MATRIX_MACOS_MIN" ] \
  || bad "macos-floor.mjs says macOS ${cli_min:-?}; the build floor is $MATRIX_MACOS_MIN"

# ── forbidden ────────────────────────────────────────────────────────────────
forbidden="$(cd "$DIST" && find . -path ./python/.venv -prune -o \( \
    -name 'test_*' -o -name '*_test' -o -name '*_test.*' -o -name '*.test.*' \
    -o -name '*.spec.*' -o -name 'conftest.py' -o -name 'setupTests.js' \
    -o -name tests -o -name __tests__ -o -name build-tests \
    -o -name '*.map' -o -name '*.dSYM' -o -name '.default*' \
    -o -name __pycache__ -o -name '*.pyc' -o -name '.DS_Store' \
    -o -name license.mjs -o -name pubkey.pem -o -name '*.tar.gz' -o -name '*.sha256' \
    \) -print)"
if [ -n "$forbidden" ]; then
  bad "files that must not ship:"; echo "$forbidden" | sed 's/^/    /' >&2
fi

# ── build-host paths ─────────────────────────────────────────────────────────
leaks="$(grep -rIl --exclude-dir=.venv -F "$ROOT" "$DIST" 2>/dev/null || true)"
if [ -n "$leaks" ]; then
  bad "text files name the build host's repo path ($ROOT):"; echo "$leaks" | sed 's/^/    /' >&2
fi

if [ "$(uname -s)" = Darwin ]; then
  [ -x "$DIST/bin/llama-server" ] || bad "missing bin/llama-server"
  for j in mac-16gb mac-mlx; do [ -f "$DIST/config/$j.json" ] || bad "missing config/$j.json"; done
  for f in "$DIST"/bin/coordinator "$DIST"/bin/proxy "$DIST"/bin/llama-server "$DIST"/bin/lib/*.dylib; do
    [ -f "$f" ] || continue
    abs="$(otool -L "$f" | tail -n +2 | awk '{print $1}' | grep -Ev '^(@|/usr/lib/|/System/)' || true)"
    [ -z "$abs" ] || bad "${f#$DIST/} links absolute path(s): $abs"
    codesign -v "$f" 2>/dev/null || bad "${f#$DIST/} has an invalid signature"
    min="$(otool -l "$f" | awk '/LC_BUILD_VERSION/{a=1} a && $1=="minos"{print $2; exit}')"
    if [ -z "$min" ]; then
      bad "${f#$DIST/} declares no minimum macOS version"
    elif [ "$(printf '%s\n%s\n' "$min" "$MATRIX_MACOS_MIN" | sort -V | tail -n 1)" != "$MATRIX_MACOS_MIN" ]; then
      bad "${f#$DIST/} needs macOS $min; the shipped floor is $MATRIX_MACOS_MIN"
    fi
  done
fi

# Two C++ runtimes in one process break exceptions and streams: use the system's.
if ls "$DIST"/bin/lib/libc++* >/dev/null 2>&1; then
  bad "bin/lib bundles its own libc++"
fi

# ── checksums ────────────────────────────────────────────────────────────────
# build-dist.sh writes SHA256SUMS after its own run of this script.
if [ -f "$DIST/SHA256SUMS" ]; then
  if ! sums="$(cd "$DIST" && shasum -a 256 -c SHA256SUMS 2>&1)"; then
    bad "SHA256SUMS check failed:"
    echo "$sums" | grep -v ': OK$' | sed 's/^/    /' >&2
  fi
fi

# ── bundled library notices ──────────────────────────────────────────────────
if ls "$DIST"/bin/lib/*.dylib >/dev/null 2>&1 && [ -z "$(ls -A "$DIST/bin/lib/licenses" 2>/dev/null)" ]; then
  bad "bin/lib bundles libraries but bin/lib/licenses is empty"
fi

[ $fail -eq 0 ] || { echo "[verify-dist] dist/ is NOT shippable" >&2; exit 1; }
echo "[verify-dist] OK — $DIST is complete and clean."
