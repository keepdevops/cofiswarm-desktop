#!/bin/bash
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
echo "ROOT=${ROOT}"

mkdir -p "$ROOT/build/modes"

# C++ sources live under cpp_core/src/ (moved from src2/ in Phase 1).
CPP_SRC="$ROOT/cpp_core/src"

# Single source of truth for the build version: the repo's package.json. Injected
# into the coordinator as MATRIX_VERSION so /api/version reports the version
# installs resolve from.
#
# It is NOT simply "$ROOT/.." — `npm run build:bin` copies this script into
# ccc_code/cpp/yyyyy/_distbuild/, which makes ROOT=ccc_code/cpp/yyyyy and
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

echo "Building libmatrix_modes.a (orchestration modes)..."
MOD_OBJS=()
shopt -s nullglob
for f in "$CPP_SRC/modes"/*.cpp; do
  base=$(basename "$f" .cpp)
  obj="$ROOT/build/modes/${base}.o"
  c++ -std=c++17 -O2 -c -o "$obj" "$f" -I"$CPP_SRC"
  MOD_OBJS+=("$obj")
done
shopt -u nullglob
if [ "${#MOD_OBJS[@]}" -eq 0 ]; then
  echo "❌ No sources under cpp_core/src/modes/*.cpp" >&2
  exit 1
fi
ar rcs "$ROOT/build/libmatrix_modes.a" "${MOD_OBJS[@]}"

uname_s="$(uname -s)"
MOD_LINK=()
if [ "$uname_s" = "Darwin" ]; then
  MOD_LINK+=( -Wl,-force_load,"$ROOT/build/libmatrix_modes.a" )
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
  MLX_SOURCES+=("$CPP_SRC/model_registry.cpp")
  echo "MLX native coordinator routes ENABLED (MATRIX_MLX_NATIVE_COORD=1)"
else
  echo "⚠️  MATRIX_MLX_NATIVE_COORD=0 — this coordinator differs from the shipped build" >&2
fi

# MS-161 Phase D: opt-in AddressSanitizer build for the ship-gate sanitizer run.
# Set MATRIX_SANITIZE=address. LeakSanitizer is unavailable on macOS arm64;
# ASan still catches use-after-free / overflows. For the optional MATRIX_MLX_INPROC
# build, pass LSAN_OPTIONS=suppressions=scripts/asan_python.supp to silence the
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
  MLX_ENV="${MLX_ENV_PREFIX:-$HOME/miniforge3/envs/mlx-env}"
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
#   macOS  → Homebrew (`brew install prometheus-cpp libpq`); libpq is keg-only.
#   Linux  → pkg-config (`apt install libpq-dev` ships libpq.pc; prometheus-cpp
#            built from source installs prometheus-cpp-core.pc). Falls back to
#            bare -l flags + default search paths if a .pc file isn't found.
PROM_INC_FLAGS=()              # -I / -L for the compile+link line
PQ_INC_FLAGS=()
PROM_LINK=(-lprometheus-cpp-core)
PQ_LINK=(-lpq)
if [ "$uname_s" = "Darwin" ]; then
  BREW_PREFIX="$( (command -v brew >/dev/null 2>&1 && brew --prefix) || echo /opt/homebrew )"
  PROM_INC_FLAGS=(-I"$BREW_PREFIX/include" -L"$BREW_PREFIX/lib")
  PQ_INC_FLAGS=(-I"$BREW_PREFIX/opt/libpq/include" -L"$BREW_PREFIX/opt/libpq/lib")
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

# Sprint 60 step 2: ZMQ Subject→Observer bus publisher. Shared topic schema is
# in zmq-bridge/include (sibling of yyyyy); libzmq via pkg-config (step-0 prereq).
ZMQ_INC_FLAGS=(-I"$ROOT/../zmq-bridge/include")
ZMQ_LINK=(-lzmq)
if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists libzmq 2>/dev/null; then
  ZMQ_INC_FLAGS+=($(pkg-config --cflags libzmq))
  ZMQ_LINK=($(pkg-config --libs libzmq))
else
  echo "⚠️  libzmq not found via pkg-config — linking bare -lzmq (run: brew install zeromq cppzmq pkgconf)" >&2
fi

# Compile vendored BLAKE2b as C (header uses extern "C" for C++ callers).
cc -std=c99 -O2 -c -o "$ROOT/build/blake2b.o" "$CPP_SRC/blake2b.c"

c++ -std=c++17 -O2 "${VERSION_FLAG[@]}" "${MLX_FLAGS[@]}" "${SANITIZE_FLAGS[@]}" "${INPROC_FLAGS[@]}" "${INPROC_INCLUDES[@]}" -o "$ROOT/coordinator" \
   "${PROM_INC_FLAGS[@]}" \
   "${PQ_INC_FLAGS[@]}" \
   "${ZMQ_INC_FLAGS[@]}" \
   "$CPP_SRC/coordinator.cpp" \
   "$CPP_SRC/coordinator_setup.cpp" \
   "$CPP_SRC/config/swarm_config_resolve.cpp" \
   "$CPP_SRC/config/coordinator_config_validate.cpp" \
   "$CPP_SRC/config/swarm_config_dir_load.cpp" \
   "$CPP_SRC/config/path_expand.cpp" \
   "$CPP_SRC/telemetry.cpp" \
   "$CPP_SRC/coordinator_context.cpp" \
   "$CPP_SRC/mode_module.cpp" \
   "$CPP_SRC/session_store.cpp" \
   "$CPP_SRC/session_store_text.cpp" \
   "$CPP_SRC/token_ledger.cpp" \
   "$CPP_SRC/rss_generator.cpp" \
   "$CPP_SRC/synthesis_budget.cpp" \
   "$CPP_SRC/synthesis_budget_assemble.cpp" \
   "$CPP_SRC/synthesis_tiered.cpp" \
   "$CPP_SRC/coordinator_routes.cpp" \
   "$CPP_SRC/coordinator_routes_mlx.cpp" \
   "$CPP_SRC/mlx_session_store.cpp" \
   "$CPP_SRC/coordinator_routes_agents_meta.cpp" \
   "$CPP_SRC/coordinator_routes_agent_tokens.cpp" \
   "$CPP_SRC/coordinator_routes_core.cpp" \
   "$CPP_SRC/coordinator_routes_dispatch.cpp" \
   "$CPP_SRC/coordinator_routes_dispatch_prepare.cpp" \
   "$CPP_SRC/coordinator_routes_architect_stream.cpp" \
   "$CPP_SRC/zmq_event_publisher.cpp" \
   "$CPP_SRC/zmq_synthesis_reducer.cpp" \
   "$CPP_SRC/coordinator_routes_architect_stream_modes.cpp" \
   "$CPP_SRC/coordinator_routes_architect_stream_graph.cpp" \
   "$CPP_SRC/coordinator_routes_architect_stream_pipeline.cpp" \
   "$CPP_SRC/coordinator_routes_architect_stream_router.cpp" \
   "$CPP_SRC/coordinator_routes_architect_synthesis.cpp" \
   "$CPP_SRC/coordinator_routes_architect_persist.cpp" \
   "$CPP_SRC/coordinator_routes_filters.cpp" \
   "$CPP_SRC/coordinator_routes_health_agents.cpp" \
   "$CPP_SRC/coordinator_routes_misc.cpp" \
   "$CPP_SRC/coordinator_kv_ops.cpp" \
   "$CPP_SRC/coordinator_routes_cache.cpp" \
   "$CPP_SRC/coordinator_routes_modes.cpp" \
   "$CPP_SRC/coordinator_routes_modes_put.cpp" \
   "$CPP_SRC/coordinator_routes_graphs.cpp" \
   "$CPP_SRC/coordinator_custom_modes.cpp" \
   "$CPP_SRC/coordinator_routes_presets.cpp" \
   "$CPP_SRC/coordinator_routes_rag_health.cpp" \
   "$CPP_SRC/swarm_config_store.cpp" \
   "$CPP_SRC/swarm_config_roster.cpp" \
   "$CPP_SRC/agent_client.cpp" \
   "$CPP_SRC/agent_client_http.cpp" \
   "$CPP_SRC/inference_backend.cpp" \
   "$CPP_SRC/inference_backend_http.cpp" \
   "$CPP_SRC/backend_router.cpp" \
   "$CPP_SRC/agent_client_pool.cpp" \
   "$CPP_SRC/agent_health.cpp" \
   "$CPP_SRC/agent_metrics.cpp" \
   "$CPP_SRC/agent_stream.cpp" \
   "$CPP_SRC/agent_stream_pool.cpp" \
   "$CPP_SRC/agent_stream_sse.cpp" \
   "$CPP_SRC/pressure_snapshot.cpp" \
   "$CPP_SRC/pressure_snapshot_llama.cpp" \
   "$CPP_SRC/pressure_snapshot_vllm.cpp" \
   "$CPP_SRC/pressure_snapshot_mlx.cpp" \
   "$CPP_SRC/host_memory.cpp" \
   "$CPP_SRC/pressure.cpp" \
   "$CPP_SRC/pressure_evict.cpp" \
   "$CPP_SRC/pressure_evict_score.cpp" \
   "$CPP_SRC/response_cache.cpp" \
   "$CPP_SRC/mlx_inflight.cpp" \
   "$CPP_SRC/kv_router.cpp" \
   "$CPP_SRC/code_fence_normalize.cpp" \
   "$CPP_SRC/rag_config.cpp" \
   "$CPP_SRC/rag_embed.cpp" \
   "$CPP_SRC/rag_client.cpp" \
   "$CPP_SRC/rag_client_http.cpp" \
   "$ROOT/build/blake2b.o" \
   "${MLX_SOURCES[@]}" \
   "${INPROC_SOURCES[@]}" \
   -I"$CPP_SRC" \
   "${MOD_LINK[@]}" \
   "${INPROC_LIBS[@]}" \
   "${PROM_LINK[@]}" \
   "${PQ_LINK[@]}" \
   "${ZMQ_LINK[@]}" \
   -pthread

echo "Building proxy..."
c++ -std=c++17 -O2 -o "$ROOT/proxy" \
  "$CPP_SRC/proxy.cpp" \
  "$CPP_SRC/proxy_routes.cpp" \
  "$CPP_SRC/proxy_routes_system.cpp" \
  "$CPP_SRC/proxy_routes_convert.cpp" \
  "$CPP_SRC/proxy_routes_convert_jobs.cpp" \
  "$CPP_SRC/proxy_routes_orchestrate.cpp" \
  "$CPP_SRC/proxy_file_io.cpp" \
  "$CPP_SRC/proxy_models_scan.cpp" \
  "$CPP_SRC/proxy_configure.cpp" \
  "$CPP_SRC/proxy_configure_idempotent.cpp" \
  "$CPP_SRC/proxy_configure_diff.cpp" \
  "$CPP_SRC/proxy_configure_ports_build.cpp" \
  "$CPP_SRC/proxy_configure_ports_write.cpp" \
  "$CPP_SRC/proxy_configure_spawn.cpp" \
  "$CPP_SRC/config/path_expand.cpp" \
  "$CPP_SRC/proxy_configure_health.cpp" \
  "$CPP_SRC/host_memory.cpp" \
  "$CPP_SRC/proxy_configure_kill_prepare.cpp" \
  "$CPP_SRC/proxy_configure_coordinator_startup.cpp" \
  "$CPP_SRC/proxy_shutdown_swarm.cpp" \
  "$CPP_SRC/proxy_validate.cpp" \
  "$CPP_SRC/proxy_validate_vllm.cpp" \
  "$CPP_SRC/proxy_validate_gguf.cpp" \
  "$CPP_SRC/matrix_env.cpp" \
  -I"$CPP_SRC" \
  -pthread

### mkdir -p "$ROOT/bin/logs"
### cp "$ROOT/src2/swarm-config.json" "$ROOT/bin/."

mkdir -p "$ROOT/logs"
ls -lart "$ROOT/proxy"
ls -lart "$ROOT/coordinator"
ls -lart "$ROOT/build/libmatrix_modes.a"

echo "Building matrix_config_service..."
c++ -std=c++17 -O2 -o "$ROOT/matrix_config_service" \
  "$CPP_SRC/config_service_main.cpp" \
  -I"$CPP_SRC" \
  -pthread
ls -lart "$ROOT/matrix_config_service"

echo "Production build complete: coordinator + proxy + matrix_config_service + libmatrix_modes.a."
echo "C++ unit-test binaries are built separately by build_cpp_tests.sh."
# EOF
