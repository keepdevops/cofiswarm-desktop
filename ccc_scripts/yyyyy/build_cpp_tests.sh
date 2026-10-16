#!/bin/bash
set -e

# Builds the C++ unit-test binaries. Split out of build_cpp_binaries.sh (which now
# builds only the production coordinator/proxy/config_service) so rebuilding those
# no longer recompiles the tests. Runnable from anywhere: like build_cpp_cmake.sh,
# locate the repo root by walking up to package.json, then build in the C++ tree.
# (The old `dirname $0/..` resolved to ccc_scripts/ once this script moved there,
# so every compile failed on a nonexistent ccc_scripts/cpp_core/src.)
REPO="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
ROOT="$REPO/ccc_code/cpp/yyyyy"
if [ ! -d "$ROOT/cpp_core/src" ]; then
  echo "build_cpp_tests: C++ tree not found at $ROOT (repo root: $REPO)" >&2
  exit 1
fi
echo "ROOT=${ROOT}"

CPP_SRC="$ROOT/cpp_core/src"
mkdir -p "$ROOT/build"

# Opt-in AddressSanitizer (mirrors build_cpp_binaries.sh). Set MATRIX_SANITIZE=address.
SANITIZE_FLAGS=()
if [ "${MATRIX_SANITIZE:-}" = "address" ]; then
  SANITIZE_FLAGS+=("-fsanitize=address" "-fno-omit-frame-pointer" "-g")
  echo "AddressSanitizer ENABLED (MATRIX_SANITIZE=address)"
fi

# libpq for rag_embed_test, resolved the same way build_cpp_binaries.sh does:
#   macOS → Homebrew, where libpq is keg-only so it is not on the default path.
#   Linux → pkg-config (libpq-dev ships libpq.pc). The Homebrew prefix was
#           hardcoded here, so on Linux <libpq-fe.h> — which lives in
#           /usr/include/postgresql, not /usr/include — was never found and
#           rag_embed_test could not compile at all.
uname_s="$(uname -s)"
PQ_FLAGS=()
PQ_LINK=(-lpq)
if [ "$uname_s" = "Darwin" ]; then
  BREW_PREFIX="$( (command -v brew >/dev/null 2>&1 && brew --prefix) || echo /opt/homebrew )"
  PQ_FLAGS=(-I"$BREW_PREFIX/opt/libpq/include" -L"$BREW_PREFIX/opt/libpq/lib")
elif command -v pkg-config >/dev/null 2>&1 && pkg-config --exists libpq 2>/dev/null; then
  # Deliberate word-split: pkg-config emits a flag list, not one argument.
  PQ_FLAGS=($(pkg-config --cflags libpq))
  PQ_LINK=($(pkg-config --libs libpq))
else
  echo "⚠️  libpq not found via pkg-config — linking bare -lpq (run: apt install libpq-dev)" >&2
fi

# Vendored BLAKE2b (built as C) — rag_embed_test links it. Self-contained build.
cc -std=c99 -O2 -c -o "$ROOT/build/blake2b.o" "$CPP_SRC/blake2b.c"

echo "Building swarm_config_store_test..."
c++ -std=c++17 -O0 -g -o "$ROOT/swarm_config_store_test" \
  "$REPO/ccc_test/cpp/swarm_config_store_test.cpp" \
  "$CPP_SRC/swarm_config_store.cpp" \
  "$CPP_SRC/swarm_config_roster.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/swarm_config_store_test"

echo "Building test_catalog_resolve..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_catalog_resolve" \
  "$REPO/ccc_test/cpp/test_catalog_resolve.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_catalog_resolve"
echo "Building test_models_scan..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_models_scan" \
  "$REPO/ccc_test/cpp/test_models_scan.cpp" \
  "$CPP_SRC/proxy_models_scan.cpp" \
  -I"$CPP_SRC" -I"$ROOT/cpp_core/include" -I"$ROOT/cpp_core/third_party"
ls -lart "$ROOT/test_models_scan"
echo "Building test_memory_budget..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_memory_budget" \
  "$REPO/ccc_test/cpp/test_memory_budget.cpp" \
  "$CPP_SRC/proxy_memory_budget.cpp" \
  "$CPP_SRC/gguf_kv_shape.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_memory_budget"
echo "Building test_run_record..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_run_record" \
  "$REPO/ccc_test/cpp/test_run_record.cpp" \
  "$CPP_SRC/session_store.cpp" \
  "$CPP_SRC/session_store_text.cpp" \
  "$CPP_SRC/code_fence_normalize.cpp" \
  -I"$CPP_SRC" -I"$ROOT/cpp_core/include" -I"$ROOT/cpp_core/third_party"
ls -lart "$ROOT/test_run_record"
echo "Building test_path_expand..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_path_expand" \
  "$REPO/ccc_test/cpp/test_path_expand.cpp" \
  "$CPP_SRC/config/path_expand.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_path_expand"
echo "Building test_owned_reap..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_owned_reap" \
  "$REPO/ccc_test/cpp/test_owned_reap.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_owned_reap"
echo "Building test_owned_python_reap..."  # mlx/vllm marker + owned port kill
c++ -std=c++17 -O0 -g -o "$ROOT/test_owned_python_reap" \
  "$REPO/ccc_test/cpp/test_owned_python_reap.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_owned_python_reap"
echo "Building test_kv_erase_all_slots..."  # erase every server slot, not one per agent
c++ -std=c++17 -O0 -g -o "$ROOT/test_kv_erase_all_slots" \
  "$REPO/ccc_test/cpp/test_kv_erase_all_slots.cpp" \
  "$CPP_SRC/coordinator_kv_ops.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_kv_erase_all_slots"
echo "Building code_fence_normalize_test..."
c++ -std=c++17 -O0 -g -o "$ROOT/code_fence_normalize_test" \
  "$REPO/ccc_test/cpp/code_fence_normalize_test.cpp" \
  "$CPP_SRC/code_fence_normalize.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/code_fence_normalize_test"

echo "Building test_kv_token_semaphore..."
c++ -std=c++17 -O0 -g "${SANITIZE_FLAGS[@]}" -o "$ROOT/test_kv_token_semaphore" \
  "$REPO/ccc_test/cpp/test_kv_token_semaphore.cpp" \
  "$CPP_SRC/agent_client_pool.cpp" \
  -I"$CPP_SRC" -pthread
ls -lart "$ROOT/test_kv_token_semaphore"

BACKEND_TEST_SRCS=(
  "$CPP_SRC/inference_backend.cpp"
  "$CPP_SRC/backend_router.cpp"
)

echo "Building test_backend_registry..."
c++ -std=c++17 -O0 -g "${SANITIZE_FLAGS[@]}" -o "$ROOT/test_backend_registry" \
  "$REPO/ccc_test/cpp/test_backend_registry.cpp" \
  "${BACKEND_TEST_SRCS[@]}" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_backend_registry"

echo "Building test_backend_selection..."
c++ -std=c++17 -O0 -g "${SANITIZE_FLAGS[@]}" -o "$ROOT/test_backend_selection" \
  "$REPO/ccc_test/cpp/test_backend_selection.cpp" \
  "${BACKEND_TEST_SRCS[@]}" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_backend_selection"

echo "Building test_backend_router..."
c++ -std=c++17 -O0 -g "${SANITIZE_FLAGS[@]}" -o "$ROOT/test_backend_router" \
  "$REPO/ccc_test/cpp/test_backend_router.cpp" \
  "${BACKEND_TEST_SRCS[@]}" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_backend_router"

echo "Building test_routing_decision_log..."
c++ -std=c++17 -O0 -g "${SANITIZE_FLAGS[@]}" -o "$ROOT/test_routing_decision_log" \
  "$REPO/ccc_test/cpp/test_routing_decision_log.cpp" \
  "${BACKEND_TEST_SRCS[@]}" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_routing_decision_log"

echo "Building test_rss_generator..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_rss_generator" \
  "$REPO/ccc_test/cpp/test_rss_generator.cpp" \
  "$CPP_SRC/rss_generator.cpp" \
  -I"$CPP_SRC" -pthread
ls -lart "$ROOT/test_rss_generator"

echo "Building test_model_registry..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_model_registry" \
  "$REPO/ccc_test/cpp/test_model_registry.cpp" \
  "$CPP_SRC/model_registry.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_model_registry"

echo "Building test_prompt_cache_lcp..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_prompt_cache_lcp" \
  "$REPO/ccc_test/cpp/test_prompt_cache_lcp.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_prompt_cache_lcp"

echo "Building test_prompt_cache_codegen..."  # #291: kv_bits codegen guard (pure)
c++ -std=c++17 -O0 -g -o "$ROOT/test_prompt_cache_codegen" \
  "$REPO/ccc_test/cpp/test_prompt_cache_codegen.cpp" \
  "$CPP_SRC/model_registry_prompt_cache_codegen.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_prompt_cache_codegen"

echo "Building test_mlx_mem_guard..."  # MS-171B: pressure_exceeds_at decision (pure)
c++ -std=c++17 -O0 -g -o "$ROOT/test_mlx_mem_guard" \
  "$REPO/ccc_test/cpp/test_mlx_mem_guard.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_mlx_mem_guard"

echo "Building test_tes_compute..."  # MS-70/72: Token Efficiency Score math (pure)
c++ -std=c++17 -O0 -g -o "$ROOT/test_tes_compute" \
  "$REPO/ccc_test/cpp/test_tes_compute.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_tes_compute"

echo "Building test_token_ledger..."  # MS-71/73: token accounting + overrun gate
c++ -std=c++17 -O0 -g -o "$ROOT/test_token_ledger" \
  "$REPO/ccc_test/cpp/test_token_ledger.cpp" \
  "$CPP_SRC/token_ledger.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_token_ledger"

echo "Building test_token_budget_hierarchy..."  # MS-84: agent>mode>global resolve (pure)
c++ -std=c++17 -O0 -g -o "$ROOT/test_token_budget_hierarchy" \
  "$REPO/ccc_test/cpp/test_token_budget_hierarchy.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_token_budget_hierarchy"

echo "Building test_kv_layer_entropy..."  # MS-91: rank_for_eviction contract (pure)
c++ -std=c++17 -O0 -g -o "$ROOT/test_kv_layer_entropy" \
  "$REPO/ccc_test/cpp/test_kv_layer_entropy.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_kv_layer_entropy"

echo "Building test_port_assign..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_port_assign" \
  "$REPO/ccc_test/cpp/test_port_assign.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_port_assign"

echo "Building test_llama_spawn_args..."  # llama-server gets a unified KV pool
c++ -std=c++17 -O0 -g -o "$ROOT/test_llama_spawn_args" \
  "$REPO/ccc_test/cpp/test_llama_spawn_args.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_llama_spawn_args"

echo "Building test_gpu_layers_default..."  # fix 4: --n-gpu-layers default follows the host
c++ -std=c++17 -O0 -g -o "$ROOT/test_gpu_layers_default" \
  "$REPO/ccc_test/cpp/test_gpu_layers_default.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_gpu_layers_default"

echo "Building test_sse_usage_capture..."
c++ -std=c++17 -O0 -g -o "$ROOT/test_sse_usage_capture" \
  "$REPO/ccc_test/cpp/test_sse_usage_capture.cpp" \
  -I"$CPP_SRC"
ls -lart "$ROOT/test_sse_usage_capture"

echo "Building rag_embed_test..."
c++ -std=c++17 -O0 -g -o "$ROOT/rag_embed_test" \
  "$REPO/ccc_test/cpp/rag_embed_test.cpp" \
  "$CPP_SRC/rag_embed.cpp" \
  "$CPP_SRC/rag_client.cpp" \
  "$CPP_SRC/rag_client_http.cpp" \
  "$ROOT/build/blake2b.o" \
  -I"$CPP_SRC" \
  -DRAG_EMBED_FIXTURES="\"$REPO/ccc_test/cpp/rag_embed_fixtures.txt\"" \
  "${PQ_FLAGS[@]}" "${PQ_LINK[@]}"
ls -lart "$ROOT/rag_embed_test"

echo "Tests build complete."
# EOF
