#!/bin/bash
# Compile a complete, runnable distribution into dist/:
#   web UI  +  native C++ binaries  +  Python sidecars  +  config  +  INSTALL.md
# One command; the result runs via `node dist/cofiswarm-desktop.mjs` (see dist/INSTALL.md).
# This is the reference build: `npm run build:bin` produces the same binaries into
# the same dist/bin/, so dev runs what ships.
#
# Every run starts from an empty dist/ and ends with verify-dist.sh, so a build
# either produces the complete, clean tree or fails — never a half-updated one.
# dist/BUILD_INFO.json records what it was built from; dist/SHA256SUMS lists
# every shipped file. Tarballs need a committed tree (--allow-dirty overrides),
# so a shipped artifact can always be traced to, and rebuilt from, one commit.
#
# Usage:
#   bash ccc_scripts/build-dist.sh                  # build dist/
#   bash ccc_scripts/build-dist.sh --dist-tarball   # also emit cofiswarm-desktop-<plat>-dist-<stamp>.tar.gz (the shippable distribution)
#   bash ccc_scripts/build-dist.sh --release-tarball # also emit cofiswarm-desktop-<plat>-<stamp>.tar.gz (binaries only; legacy)
# <stamp> is the build's UTC date+time, YYYYMMDD-HHMMSSZ — one per run, shared by both.
#   bash ccc_scripts/build-dist.sh --bash-build     # binaries via build_cpp_binaries.sh instead of CMake
#   bash ccc_scripts/build-dist.sh --allow-dirty    # allow tarballs from uncommitted changes
# Both tarball flags may be combined.
set -euo pipefail

# Repo root — robust to where this script is invoked from.
ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
cd "$ROOT"

# ── options ──────────────────────────────────────────────────────────────────
RELEASE_TARBALL=0   # binaries-only cofiswarm-desktop-<plat>-<stamp>.tar.gz (legacy)
DIST_TARBALL=0      # self-contained tarball of the whole dist/ tree (the deliverable)
BIN_BUILDER=""      # build-dist-bin.sh builder: CMake by default, --bash-build for build_cpp_binaries.sh
ALLOW_DIRTY=0
for arg in "$@"; do
  case "$arg" in
    --release-tarball) RELEASE_TARBALL=1 ;;
    --dist-tarball)    DIST_TARBALL=1 ;;
    --bash-build)      BIN_BUILDER=--bash ;;
    --allow-dirty)     ALLOW_DIRTY=1 ;;
    *) echo "[build-dist] unknown option: $arg (expected --dist-tarball / --release-tarball / --bash-build / --allow-dirty)" >&2; exit 2 ;;
  esac
done

# ── preflight: fail before touching dist/, not halfway through ───────────────
die() { echo "[build-dist] ERROR: $*" >&2; exit 1; }
# A running stack executes from dist/ (brewctl and cofiswarm-desktop both use
# dist/bin; dist mode also runs dist/python/.venv). Wiping it under them kills
# the engines while the coordinator keeps answering, so every agent turns into
# "not responding". Refuse instead, and name what is running.
DIST_PIDS="$(pgrep -f "$ROOT/dist/(bin|python)/" 2>/dev/null | tr '\n' ',' | sed 's/,$//')" || true
if [ -n "$DIST_PIDS" ]; then
  die "a stack is running from $ROOT/dist — stop it before rebuilding:
$(ps -o pid=,command= -p "$DIST_PIDS" | cut -c1-160 | sed 's/^/    /')
  brewctl stack:        ./ccc_scripts/brewctl down
  cofiswarm-desktop:    Ctrl-C it, or kill -TERM the 'node cofiswarm-desktop.mjs' process"
fi
for tool in node npx python3 git; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool not found"
done
if [ -n "$BIN_BUILDER" ]; then command -v c++ >/dev/null 2>&1 || die "c++ not found"
else command -v cmake >/dev/null 2>&1 || die "cmake not found (or pass --bash-build)"; fi
[ -x "$ROOT/node_modules/.bin/vite" ] || die "node_modules missing — run 'npm ci' first"
# The build's Python steps (gen_stack_defaults.py in the C++ build, build_swarm_config.py
# in staging) import DATA/cari_store, which needs pydantic. In conda `base` that used to
# die as a traceback in step 2/3, after dist/ was already wiped. Same advice as
# brewctl_preflight.py: the control-plane env is vllm-env, not matrix-vllm.
PY_MISSING="$(python3 -c 'import importlib.util as u; print(" ".join(m for m in ("pydantic",) if u.find_spec(m) is None))')" \
  || die "python3 ($(command -v python3)) failed to run the package check"
if [ -n "$PY_MISSING" ]; then
  die "python3 is missing: ${PY_MISSING}
  interpreter: $(command -v python3) (conda env: ${CONDA_DEFAULT_ENV:-none active})
  build-dist runs in the control-plane env:   conda activate vllm-env
  (create it with 'conda env create -f environment.yml', or environment-linux.yml on Linux;
  matrix-vllm is the vLLM backend env, not the control plane)"
fi

VERSION="$(node -p "require('./package.json').version")" || die "cannot read version from package.json"
[ -n "$VERSION" ] || die "package.json has no version"
COMMIT="$(git rev-parse HEAD)"
DIRTY=false
[ -z "$(git status --porcelain)" ] || DIRTY=true
if [ "$DIRTY" = true ]; then
  if [ $((DIST_TARBALL + RELEASE_TARBALL)) -gt 0 ] && [ "$ALLOW_DIRTY" = 0 ]; then
    die "uncommitted changes — a tarball must be rebuildable from commit ${COMMIT:0:7}. Commit, or pass --allow-dirty."
  fi
  echo "[build-dist] WARNING: building from uncommitted changes (recorded in BUILD_INFO.json)" >&2
fi

# Taken once, at start, so every tarball from this run carries the same stamp.
STAMP="$(date -u +%Y%m%d-%H%M%SZ)"
echo "[build-dist] Cofiswarm/Matrix v${VERSION} @ ${COMMIT:0:7}$([ "$DIRTY" = true ] && echo ' (dirty)') — compiling distribution into dist/"

# Start from nothing: no file from an earlier build may survive into this one.
rm -rf "$ROOT/dist"
mkdir -p "$ROOT/dist"

# ── 1/3  Web UI ──────────────────────────────────────────────────────────────
echo "[build-dist] 1/3  linting and building web UI (oxlint, vite build)…"
# Vite does not lint, so the gate CRA ran during its build is an explicit step.
npx --no-install oxlint -c .oxlintrc.json --deny-warnings UI/src || die "lint failed"
# Presentation / compute / data boundaries (.claude/skills/*-layer); see check_layers.py.
python3 ccc_scripts/check_layers.py || die "layer boundaries violated"
npx --no-install vite build || die "vite build failed"

# ── 2/3  Native C++ binaries → dist/bin/ ─────────────────────────────────────
# Clean rebuild of coordinator / proxy, installed with
# their dylibs bundled into dist/bin/lib and verified. See build-dist-bin.sh.
echo "[build-dist] 2/3  rebuilding C++ binaries into dist/bin/…"
bash "$ROOT/ccc_scripts/build-dist-bin.sh" ${BIN_BUILDER:+"$BIN_BUILDER"}

# ── 3/3  Stage web + config + python + INSTALL.md ────────────────────────────
echo "[build-dist] 3/3  staging web + config + python…"
bash "$ROOT/ccc_scripts/xxxxx/stage-dist.sh"

# ── provenance + gate ────────────────────────────────────────────────────────
python3 - "$ROOT/dist/BUILD_INFO.json" "$VERSION" "$COMMIT" "$DIRTY" "$STAMP" \
          "${BIN_BUILDER:-cmake}" <<'PY'
import json, platform, subprocess, sys
out, version, commit, dirty, stamp, builder = sys.argv[1:]
def ver(*cmd):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, check=True).stdout.splitlines()[0]
    except Exception as exc:  # recorded, not fatal: provenance is best-effort per tool
        print(f"[build-dist] could not query {cmd[0]}: {exc}", file=sys.stderr)
        return None
info = {
    "product": "cofiswarm-desktop", "version": version, "commit": commit,
    "dirty": dirty == "true", "built_utc": stamp,
    "platform": f"{platform.system().lower()}-{platform.machine()}",
    "native_builder": builder.lstrip("-"),
    "toolchain": {"node": ver("node", "--version"), "python": platform.python_version(),
                  "cxx": ver("c++", "--version"), "cmake": ver("cmake", "--version")},
}
open(out, "w").write(json.dumps(info, indent=2, sort_keys=True) + "\n")
PY
bash "$ROOT/ccc_scripts/verify-dist.sh" "$ROOT/dist"
( cd "$ROOT/dist" && find . -type f ! -path './python/.venv/*' ! -name SHA256SUMS -print0 \
    | LC_ALL=C sort -z | xargs -0 shasum -a 256 > SHA256SUMS )
echo "[build-dist] wrote dist/BUILD_INFO.json + dist/SHA256SUMS ($(wc -l < "$ROOT/dist/SHA256SUMS" | tr -d ' ') files)"

# Optional: emit the self-contained distribution tarball — the actual deliverable.
# Packs the whole dist/ tree so it extracts to dist/ (matching dist/INSTALL.md's
# `cd dist`). Excludes the machine-specific venv (install.sh rebuilds it).
if [ "$DIST_TARBALL" = 1 ]; then
  PLAT="$(node -p 'process.platform + "-" + process.arch')"
  TAR="$ROOT/cofiswarm-desktop-${PLAT}-dist-${STAMP}.tar.gz"
  tar -czf "$TAR" -C "$ROOT" \
    --exclude='dist/python/.venv' \
    dist
  ( cd "$(dirname "$TAR")" && shasum -a 256 "$(basename "$TAR")" > "$(basename "$TAR").sha256" )
  echo "[build-dist] dist tarball: $TAR (+ .sha256)"
fi

# Optional, legacy: a binaries-only tarball. postinstall.mjs no longer downloads
# release assets (the dist tarball is the deliverable); kept for manual use.
# Wrapped in a top dir so it extracts with --strip-components=1.
if [ "$RELEASE_TARBALL" = 1 ]; then
  PLAT="$(node -p 'process.platform + "-" + process.arch')"
  TAR="$ROOT/cofiswarm-desktop-${PLAT}-${STAMP}.tar.gz"
  TMP="$(mktemp -d)"; mkdir -p "$TMP/cofiswarm-desktop-${PLAT}/bin"
  cp -R "$ROOT/dist/bin/"* "$TMP/cofiswarm-desktop-${PLAT}/bin/"
  tar -czf "$TAR" -C "$TMP" "cofiswarm-desktop-${PLAT}"
  ( cd "$(dirname "$TAR")" && shasum -a 256 "$(basename "$TAR")" > "$(basename "$TAR").sha256" )
  rm -rf "$TMP"
  echo "[build-dist] release tarball: $TAR (+ .sha256)"
fi

echo "[build-dist] done — dist/ is ready.  Set up + run:  cd dist && bash install.sh && node cofiswarm-desktop.mjs"
echo "[build-dist] (install.sh handles chmod, the optional Python venv, and the RAG image; --no-python / --no-docker skip those)"
echo "[build-dist] (re-run with --dist-tarball to emit the shippable cofiswarm-desktop-<plat>-dist-<stamp>.tar.gz)"
