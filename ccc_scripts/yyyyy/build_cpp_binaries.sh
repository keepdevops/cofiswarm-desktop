#!/bin/bash
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
echo "ROOT=${ROOT}"

mkdir -p "$ROOT/build/modes"

# C++ sources live under cpp_core/src/.
# ROOT is COMPUTE/cpp/yyyyy: build:bin and build-dist.sh run this script from
# a copy in COMPUTE/cpp/yyyyy/_distbuild/, never from ccc_scripts/yyyyy/.
CPP_SRC="$ROOT/cpp_core/src"
# Data-layer repositories (header-only cari_store/*.h), at the repo root.
DATA_INC="$(cd "$ROOT/../../.." && pwd)/DATA/cpp"
[ -d "$DATA_INC/cari_store" ] || { echo "❌ $DATA_INC/cari_store not found" >&2; exit 1; }
# Bundled third-party headers (json.hpp, httplib.h), shared by compute and data.
TP_INC="$(cd "$ROOT/../../.." && pwd)/third_party"
[ -f "$TP_INC/json.hpp" ] || { echo "❌ $TP_INC/json.hpp not found" >&2; exit 1; }
[ -d "$CPP_SRC" ] || { echo "❌ $CPP_SRC not found — run via 'npm run build:bin', not from ccc_scripts/yyyyy/" >&2; exit 1; }

# Source lists live in build_cpp_sources.sh. This script is usually run from a
# copy in a temp dir (build:bin, build-dist.sh, brewctl's auto-rebuild), so look
# next to it first, then walk up from ROOT to the repo's ccc_scripts/yyyyy/.
SOURCES_FILE="$(dirname "$0")/build_cpp_sources.sh"
if [ ! -f "$SOURCES_FILE" ]; then
  d="$ROOT"
  while [ "$d" != "/" ] && [ ! -f "$d/ccc_scripts/yyyyy/build_cpp_sources.sh" ]; do d="$(dirname "$d")"; done
  SOURCES_FILE="$d/ccc_scripts/yyyyy/build_cpp_sources.sh"
fi
[ -f "$SOURCES_FILE" ] || { echo "❌ build_cpp_sources.sh not found next to $0 or above $ROOT" >&2; exit 1; }
# shellcheck source=build_cpp_sources.sh
. "$SOURCES_FILE"

# Single source of truth for the build version: the repo's package.json. Injected
# into the coordinator as MATRIX_VERSION so /api/version reports the version
# installs resolve from.
#
# It is NOT simply "$ROOT/.." — `npm run build:bin` copies this script into
# COMPUTE/cpp/yyyyy/_distbuild/, which makes ROOT=COMPUTE/cpp/yyyyy and
# ROOT/../package.json a path that does not exist. That silently stamped every
# npm-driven build as "dev". Resolve it by walking up to the package.json that
# actually belongs to this product, and say so loudly when it can't be found.
MATRIX_VERSION="${MATRIX_VERSION:-${npm_package_version:-}}"
if [ -z "$MATRIX_VERSION" ]; then
  d="$ROOT"
  while [ "$d" != "/" ]; do
    if [ -f "$d/package.json" ] && grep -q '"@keepdevops/cofiswarm-desktop"' "$d/package.json"; then
      PKG_JSON="$d/package.json"
      break
    fi
    d="$(dirname "$d")"
  done
  if [ -n "${PKG_JSON:-}" ]; then
    MATRIX_VERSION="$(sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$PKG_JSON" | head -1)"
    echo "package.json=${PKG_JSON}"
  fi
fi
if [ -z "$MATRIX_VERSION" ]; then
  MATRIX_VERSION="dev"
  echo "⚠️  no @keepdevops/cofiswarm-desktop package.json found above $ROOT — stamping MATRIX_VERSION=dev." >&2
  echo "⚠️  /api/version will report 'dev'. Set MATRIX_VERSION=x.y.z to override." >&2
fi
VERSION_FLAG=(-DMATRIX_VERSION="\"${MATRIX_VERSION}\"")
echo "MATRIX_VERSION=${MATRIX_VERSION}"

# One compiler rule for every build path (this script — dev build:bin and
# build-dist.sh — and build_cpp_cmake.sh): MATRIX_CC / MATRIX_CXX when set, else
# the plain cc / c++ on PATH. CC/CXX from the environment are ignored on purpose:
# conda's mlx-env exports CC=Homebrew clang, which made builds differ by shell.
CC_BIN="${MATRIX_CC:-cc}"
CXX_BIN="${MATRIX_CXX:-c++}"
for c in "$CC_BIN" "$CXX_BIN"; do
  command -v "$c" >/dev/null 2>&1 || { echo "❌ compiler not found: $c" >&2; exit 1; }
done
_repo="$ROOT"
while [ "$_repo" != "/" ] && [ ! -f "$_repo/ccc_scripts/gen_stack_defaults.py" ]; do
  _repo="$(dirname "$_repo")"
done
if [ ! -f "$_repo/ccc_scripts/gen_stack_defaults.py" ]; then
  echo "❌ gen_stack_defaults.py not found above $ROOT" >&2
  exit 1
fi
python3 "$_repo/ccc_scripts/gen_stack_defaults.py"

echo "C++ compiler: $(command -v "$CXX_BIN") — $("$CXX_BIN" --version 2>&1 | head -1)"
echo "C compiler:   $(command -v "$CC_BIN") — $("$CC_BIN" --version 2>&1 | head -1)"

# Every translation unit compiles in parallel, one job per core
# (MATRIX_BUILD_JOBS overrides); each binary then links its objects.
JOBS="${MATRIX_BUILD_JOBS:-$( (command -v nproc >/dev/null 2>&1 && nproc) \
       || (command -v sysctl >/dev/null 2>&1 && sysctl -n hw.ncpu) || echo 2 )}"
echo "parallel compile jobs: $JOBS"

# compile_all <out-dir> — compiles paths in SRCS with CXX_FLAGS into <out-dir>,
# at most $JOBS at once; sets OBJS. Skips a unit whose object is newer than its
# source and every header. A flag change wipes that object dir. Exits on failure.
compile_all() {
  local out="$1" f obj pids=() fail=0 stamp flags_now newest_h
  mkdir -p "$out"
  stamp="$out/.cxxflags"
  flags_now="$(printf '%s\n' "${CXX_FLAGS[@]}")"
  if [ ! -f "$stamp" ] || [ "$(cat "$stamp")" != "$flags_now" ]; then
    rm -rf "$out"
    mkdir -p "$out"
    printf '%s\n' "$flags_now" > "$stamp"
  fi
  newest_h="$(python3 - "$CPP_SRC" <<'PY'
import os, sys
root = sys.argv[1]
newest = ""
newest_m = -1.0
for dirpath, _, files in os.walk(root):
    for name in files:
        if not name.endswith(".h"):
            continue
        path = os.path.join(dirpath, name)
        m = os.stat(path).st_mtime
        if m > newest_m:
            newest_m = m
            newest = path
print(newest)
PY
)"
  OBJS=()
  for f in "${SRCS[@]}"; do
    obj="$out/$(printf '%s' "${f#"$CPP_SRC"/}" | tr '/' '_' | sed 's/\.cpp$/.o/')"
    OBJS+=("$obj")
    if [ -f "$obj" ] && [ ! "$f" -nt "$obj" ] && { [ -z "$newest_h" ] || [ ! "$newest_h" -nt "$obj" ]; }; then
      continue
    fi
    echo "compile $(basename "$f")"
    "$CXX_BIN" "${CXX_FLAGS[@]}" -c -o "$obj" "$f" &
    pids+=($!)
    if [ "${#pids[@]}" -ge "$JOBS" ]; then
      wait "${pids[0]}" || fail=1
      pids=("${pids[@]:1}")
    fi
  done
  for p in "${pids[@]}"; do wait "$p" || fail=1; done
  [ "$fail" -eq 0 ] || { echo "❌ compile failed in $out — see the errors above" >&2; exit 1; }
}

uname_s="$(uname -s)"
MIN_FLAGS=()
if [ "$uname_s" = "Darwin" ]; then
  # shellcheck source=macos_target.sh
  . "$_repo/ccc_scripts/yyyyy/macos_target.sh"
  MACOS_DEPS="$(bash "$_repo/ccc_scripts/yyyyy/macos_deps.sh")"
  export MACOSX_DEPLOYMENT_TARGET="$MATRIX_MACOS_MIN"
  MIN_FLAGS=(-mmacosx-version-min="$MATRIX_MACOS_MIN")
  echo "macOS floor: $MATRIX_MACOS_MIN — libraries from $MACOS_DEPS"
fi
echo "Building libmatrix_modes.a (orchestration modes)..."
shopt -s nullglob
SRCS=("$CPP_SRC/modes"/*.cpp)
shopt -u nullglob
if [ "${#SRCS[@]}" -eq 0 ]; then
  echo "❌ No sources under cpp_core/src/modes/*.cpp" >&2
  exit 1
fi
CXX_FLAGS=(-std=c++17 -O2 "${MIN_FLAGS[@]}" -I"$CPP_SRC" -I"$DATA_INC" -I"$TP_INC")
compile_all "$ROOT/build/modes"
rm -f "$ROOT/build/libmatrix_modes.a"
ar rcs "$ROOT/build/libmatrix_modes.a" "${OBJS[@]}"

MOD_LINK=()
if [ "$uname_s" = "Darwin" ]; then
  MOD_LINK+=( -Wl,-force_load,"$ROOT/build/libmatrix_modes.a" )
  # Room in the header for bundle_native_libs.sh to rewrite dylib paths.
  MOD_LINK+=( -Wl,-headerpad_max_install_names )
else
  MOD_LINK+=( -Wl,--whole-archive "$ROOT/build/libmatrix_modes.a" -Wl,--no-whole-archive )
fi

# MS-132: native MLX coordinator routes. ON by default — this is the shipped
# build (build-dist.sh), and dev builds must match it. MATRIX_MLX_NATIVE_COORD=0 opts out.
MLX_FLAGS=()
MLX_SOURCES=()
if [ "${MATRIX_MLX_NATIVE_COORD:-1}" = "1" ]; then
  MLX_FLAGS+=("-DMATRIX_MLX_NATIVE_COORD=1")
  # MS-68 Phase 2a: the unified model registry (accounting + pressure) links into
  # the coordinator whenever native MLX routes are on.
  MLX_SOURCES+=("${MLX_NATIVE_SRCS[@]}")
  echo "MLX native coordinator routes ENABLED (MATRIX_MLX_NATIVE_COORD=1)"
else
  echo "⚠️  MATRIX_MLX_NATIVE_COORD=0 — this coordinator differs from the shipped build" >&2
fi

# MS-161 Phase D: opt-in AddressSanitizer build for the ship-gate sanitizer run.
# Set MATRIX_SANITIZE=address. LeakSanitizer is unavailable on macOS arm64;
# ASan still catches use-after-free / overflows. For the optional MATRIX_MLX_INPROC
# build, pass LSAN_OPTIONS=suppressions=ccc_scripts/xxxxx/asan_python.supp to silence the
# embedded-CPython allocator false positives.
SANITIZE_FLAGS=()
if [ "${MATRIX_SANITIZE:-}" = "address" ]; then
  SANITIZE_FLAGS+=("-fsanitize=address" "-fno-omit-frame-pointer" "-g")
  echo "AddressSanitizer ENABLED (MATRIX_SANITIZE=address)"
fi

# MS-161 Phase B: opt-in in-process MLX inference (embeds CPython + mlx_lm in the
# coordinator). Darwin arm64 only. Set MATRIX_MLX_INPROC=1 to enable.
# model_registry_embed.cpp embeds Python via PyRun_String — needs libpython only;
# libmlx is dlopen'd transitively by Python's mlx extension at runtime.
INPROC_FLAGS=()
INPROC_INCLUDES=()
INPROC_SOURCES=()
INPROC_LIBS=()
if [ "${MATRIX_MLX_INPROC:-0}" = "1" ]; then
  _mlx_sh="$(dirname "$0")/../mlx-env.sh"
  if [ ! -f "$_mlx_sh" ]; then
    d="$ROOT"
    while [ "$d" != "/" ] && [ ! -f "$d/ccc_scripts/mlx-env.sh" ]; do d="$(dirname "$d")"; done
    _mlx_sh="$d/ccc_scripts/mlx-env.sh"
  fi
  if [ ! -f "$_mlx_sh" ]; then
    echo "FATAL: mlx-env.sh not found (needed for MATRIX_MLX_INPROC)" >&2
    exit 4
  fi
  # shellcheck source=../mlx-env.sh
  . "$_mlx_sh"
  MLX_ENV="$(default_mlx_env)"
  unset _mlx_sh
  PY_INC="$MLX_ENV/include/python3.12"
  PY_DYLIB="$MLX_ENV/lib/libpython3.12.dylib"
  if [ ! -f "$PY_INC/Python.h" ] || [ ! -f "$PY_DYLIB" ]; then
    echo "FATAL: MATRIX_MLX_INPROC=1 but libpython3.12 not found under $MLX_ENV" >&2
    exit 4
  fi
  INPROC_FLAGS+=("-DMATRIX_MLX_INPROC=1" "-DMATRIX_MLX_EMBED=1")
  INPROC_INCLUDES+=("-I$PY_INC")
  INPROC_SOURCES+=("$CPP_SRC/model_registry_embed.cpp")
  INPROC_SOURCES+=("$CPP_SRC/model_registry_prompt_cache.cpp")  # MS-68 2c′-B
  INPROC_SOURCES+=("$CPP_SRC/model_registry_prompt_cache_codegen.cpp")  # #291: pure codegen
  INPROC_LIBS+=("$PY_DYLIB" "-Wl,-rpath,$MLX_ENV/lib")
  echo "MLX in-process inference ENABLED (MATRIX_MLX_INPROC=1) — linking $PY_DYLIB"
fi

echo "Building coordinator..."
# prometheus-cpp (header + core lib, required for /metrics) and libpq (optional
# RAG retrieval path) are resolved per platform:
#   macOS  → the macos_deps.sh prefix (Homebrew's libraries need a newer macOS).
#   Linux  → pkg-config (`apt install libpq-dev` ships libpq.pc; prometheus-cpp
#            built from source installs prometheus-cpp-core.pc). Falls back to
#            bare -l flags + default search paths if a .pc file isn't found.
PROM_INC_FLAGS=()              # -I for the compile step
PQ_INC_FLAGS=()
PROM_LIB_FLAGS=()              # -L for the link step
PQ_LIB_FLAGS=()
PROM_LINK=(-lprometheus-cpp-core)
PQ_LINK=(-lpq)
if [ "$uname_s" = "Darwin" ]; then
  PROM_INC_FLAGS=(-I"$MACOS_DEPS/include")
  # Full paths, never -L: the prefix also holds a libc++ that -lc++ would pick.
  PROM_LINK=("$MACOS_DEPS/lib/libprometheus-cpp-core.a")
  PQ_LINK=("$MACOS_DEPS/lib/libpq.dylib")
  PQ_INC_FLAGS=()
  # This rpath lets bundle_native_libs.sh resolve the dylibs before rewriting it.
  PQ_LIB_FLAGS=(-Wl,-rpath,"$MACOS_DEPS/lib")
else
  if command -v pkg-config >/dev/null 2>&1; then
    for mod in prometheus-cpp-core libprometheus-cpp-core; do
      if pkg-config --exists "$mod" 2>/dev/null; then
        PROM_INC_FLAGS=($(pkg-config --cflags "$mod"))
        PROM_LINK=($(pkg-config --libs "$mod"))
        break
      fi
    done
    if pkg-config --exists libpq 2>/dev/null; then
      PQ_INC_FLAGS=($(pkg-config --cflags libpq))
      PQ_LINK=($(pkg-config --libs libpq))
    fi
  fi
fi

# Compile vendored BLAKE2b as C (header uses extern "C" for C++ callers).
"$CC_BIN" -std=c99 -O2 "${MIN_FLAGS[@]}" -c -o "$ROOT/build/blake2b.o" "$CPP_SRC/blake2b.c"

SRCS=("${COORDINATOR_SRCS[@]}" "${MLX_SOURCES[@]}" "${INPROC_SOURCES[@]}")
CXX_FLAGS=(-std=c++17 -O2 -pthread "${MIN_FLAGS[@]}" "${VERSION_FLAG[@]}" "${MLX_FLAGS[@]}" "${SANITIZE_FLAGS[@]}"
           "${INPROC_FLAGS[@]}" "${INPROC_INCLUDES[@]}" "${PROM_INC_FLAGS[@]}" "${PQ_INC_FLAGS[@]}"
           -I"$CPP_SRC" -I"$DATA_INC" -I"$TP_INC")
compile_all "$ROOT/build/obj/coordinator"
"$CXX_BIN" -std=c++17 -O2 -pthread "${SANITIZE_FLAGS[@]}" -o "$ROOT/coordinator" \
   "${OBJS[@]}" "$ROOT/build/blake2b.o" \
   "${MOD_LINK[@]}" "${INPROC_LIBS[@]}" \
   "${PROM_LIB_FLAGS[@]}" "${PQ_LIB_FLAGS[@]}" "${PROM_LINK[@]}" "${PQ_LINK[@]}"

echo "Building proxy..."
SRCS=("${PROXY_SRCS[@]}")
CXX_FLAGS=(-std=c++17 -O2 -pthread "${MIN_FLAGS[@]}" -I"$CPP_SRC" -I"$DATA_INC" -I"$TP_INC")
compile_all "$ROOT/build/obj/proxy"
"$CXX_BIN" -std=c++17 -O2 -pthread -o "$ROOT/proxy" "${OBJS[@]}"

mkdir -p "$ROOT/logs"
ls -lart "$ROOT/proxy"
ls -lart "$ROOT/coordinator"
ls -lart "$ROOT/build/libmatrix_modes.a"

echo "Production build complete: coordinator + proxy + libmatrix_modes.a."
# EOF
