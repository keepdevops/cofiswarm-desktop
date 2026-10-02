# Source lists for the Matrix native binaries.
#
# These mirror ccc_scripts/yyyyy/build_cpp_binaries.sh, the shipped build. They are explicit
# rather than globbed on purpose: cpp_core/src holds 98 .cpp files, but the
# coordinator links ~75 and the proxy ~24, and mlx_embed.cpp must never be linked
# into either (it is the only source that includes real MLX headers and it is
# Darwin-arm64 only). A glob would silently pull it in and break the Linux build.
#
# The modes/ directory IS globbed, matching the bash build, so a newly added
# orchestration mode is picked up without editing this file.

set(MATRIX_CORE "${CMAKE_CURRENT_SOURCE_DIR}/cpp_core/src")

file(GLOB MATRIX_MODES_SOURCES CONFIGURE_DEPENDS "${MATRIX_CORE}/modes/*.cpp")
if(NOT MATRIX_MODES_SOURCES)
  message(FATAL_ERROR "No sources under cpp_core/src/modes/*.cpp")
endif()

set(MATRIX_COORDINATOR_SOURCES
  "${MATRIX_CORE}/coordinator.cpp"
  "${MATRIX_CORE}/coordinator_setup.cpp"
  "${MATRIX_CORE}/config/swarm_config_resolve.cpp"
  "${MATRIX_CORE}/config/coordinator_config_validate.cpp"
  "${MATRIX_CORE}/config/swarm_config_dir_load.cpp"
  "${MATRIX_CORE}/config/path_expand.cpp"
  "${MATRIX_CORE}/telemetry.cpp"
  "${MATRIX_CORE}/coordinator_context.cpp"
  "${MATRIX_CORE}/mode_module.cpp"
  "${MATRIX_CORE}/session_store.cpp"
  "${MATRIX_CORE}/session_store_text.cpp"
  "${MATRIX_CORE}/token_ledger.cpp"
  "${MATRIX_CORE}/rss_generator.cpp"
  "${MATRIX_CORE}/synthesis_budget.cpp"
  "${MATRIX_CORE}/synthesis_budget_assemble.cpp"
  "${MATRIX_CORE}/synthesis_tiered.cpp"
  "${MATRIX_CORE}/coordinator_routes.cpp"
  "${MATRIX_CORE}/coordinator_routes_mlx.cpp"
  "${MATRIX_CORE}/mlx_session_store.cpp"
  "${MATRIX_CORE}/coordinator_routes_agents_meta.cpp"
  "${MATRIX_CORE}/coordinator_routes_agent_tokens.cpp"
  "${MATRIX_CORE}/coordinator_routes_core.cpp"
  "${MATRIX_CORE}/coordinator_routes_dispatch.cpp"
  "${MATRIX_CORE}/coordinator_routes_dispatch_prepare.cpp"
  "${MATRIX_CORE}/coordinator_routes_architect_stream.cpp"
  "${MATRIX_CORE}/zmq_event_publisher.cpp"
  "${MATRIX_CORE}/zmq_synthesis_reducer.cpp"
  "${MATRIX_CORE}/coordinator_routes_architect_stream_modes.cpp"
  "${MATRIX_CORE}/coordinator_routes_architect_stream_graph.cpp"
  "${MATRIX_CORE}/coordinator_routes_architect_stream_pipeline.cpp"
  "${MATRIX_CORE}/coordinator_routes_architect_stream_router.cpp"
  "${MATRIX_CORE}/coordinator_routes_architect_synthesis.cpp"
  "${MATRIX_CORE}/coordinator_routes_architect_persist.cpp"
  "${MATRIX_CORE}/coordinator_routes_filters.cpp"
  "${MATRIX_CORE}/coordinator_routes_health_agents.cpp"
  "${MATRIX_CORE}/coordinator_routes_misc.cpp"
  "${MATRIX_CORE}/coordinator_kv_ops.cpp"
  "${MATRIX_CORE}/coordinator_routes_cache.cpp"
  "${MATRIX_CORE}/coordinator_routes_modes.cpp"
  "${MATRIX_CORE}/coordinator_routes_modes_put.cpp"
  "${MATRIX_CORE}/coordinator_routes_graphs.cpp"
  "${MATRIX_CORE}/coordinator_custom_modes.cpp"
  "${MATRIX_CORE}/coordinator_routes_presets.cpp"
  "${MATRIX_CORE}/coordinator_routes_rag_health.cpp"
  "${MATRIX_CORE}/swarm_config_store.cpp"
  "${MATRIX_CORE}/swarm_config_roster.cpp"
  "${MATRIX_CORE}/agent_client.cpp"
  "${MATRIX_CORE}/agent_client_http.cpp"
  "${MATRIX_CORE}/inference_backend.cpp"
  "${MATRIX_CORE}/inference_backend_http.cpp"
  "${MATRIX_CORE}/backend_router.cpp"
  "${MATRIX_CORE}/agent_client_pool.cpp"
  "${MATRIX_CORE}/agent_health.cpp"
  "${MATRIX_CORE}/agent_metrics.cpp"
  "${MATRIX_CORE}/agent_stream.cpp"
  "${MATRIX_CORE}/agent_stream_pool.cpp"
  "${MATRIX_CORE}/agent_stream_sse.cpp"
  "${MATRIX_CORE}/pressure_snapshot.cpp"
  "${MATRIX_CORE}/pressure_snapshot_llama.cpp"
  "${MATRIX_CORE}/pressure_snapshot_vllm.cpp"
  "${MATRIX_CORE}/pressure_snapshot_mlx.cpp"
  "${MATRIX_CORE}/host_memory.cpp"
  "${MATRIX_CORE}/pressure.cpp"
  "${MATRIX_CORE}/pressure_evict.cpp"
  "${MATRIX_CORE}/pressure_evict_score.cpp"
  "${MATRIX_CORE}/response_cache.cpp"
  "${MATRIX_CORE}/mlx_inflight.cpp"
  "${MATRIX_CORE}/kv_router.cpp"
  "${MATRIX_CORE}/code_fence_normalize.cpp"
  "${MATRIX_CORE}/rag_config.cpp"
  "${MATRIX_CORE}/rag_embed.cpp"
  "${MATRIX_CORE}/rag_client.cpp"
  "${MATRIX_CORE}/rag_client_http.cpp"
)

set(MATRIX_PROXY_SOURCES
  "${MATRIX_CORE}/proxy.cpp"
  "${MATRIX_CORE}/proxy_routes.cpp"
  "${MATRIX_CORE}/proxy_routes_system.cpp"
  "${MATRIX_CORE}/proxy_routes_convert.cpp"
  "${MATRIX_CORE}/proxy_routes_convert_jobs.cpp"
  "${MATRIX_CORE}/proxy_routes_orchestrate.cpp"
  "${MATRIX_CORE}/proxy_file_io.cpp"
  "${MATRIX_CORE}/proxy_models_scan.cpp"
  "${MATRIX_CORE}/proxy_configure.cpp"
  "${MATRIX_CORE}/proxy_configure_idempotent.cpp"
  "${MATRIX_CORE}/proxy_configure_diff.cpp"
  "${MATRIX_CORE}/proxy_configure_ports_build.cpp"
  "${MATRIX_CORE}/proxy_configure_ports_write.cpp"
  "${MATRIX_CORE}/proxy_configure_spawn.cpp"
  "${MATRIX_CORE}/config/path_expand.cpp"
  "${MATRIX_CORE}/proxy_configure_health.cpp"
  "${MATRIX_CORE}/host_memory.cpp"
  "${MATRIX_CORE}/proxy_configure_kill_prepare.cpp"
  "${MATRIX_CORE}/proxy_configure_coordinator_startup.cpp"
  "${MATRIX_CORE}/proxy_shutdown_swarm.cpp"
  "${MATRIX_CORE}/proxy_validate.cpp"
  "${MATRIX_CORE}/proxy_validate_vllm.cpp"
  "${MATRIX_CORE}/proxy_validate_gguf.cpp"
  "${MATRIX_CORE}/matrix_env.cpp"
)

# Linked into the coordinator only when MATRIX_MLX_NATIVE_COORD is ON (the
# shipped default) — the bash build's MLX_SOURCES. The MATRIX_MLX_INPROC sources
# (model_registry_embed / _prompt_cache*) remain bash-only: the shipped build
# does not enable in-process inference.
set(MATRIX_MLX_NATIVE_SOURCES
  "${MATRIX_CORE}/model_registry.cpp"
)

set(MATRIX_CONFIG_SERVICE_SOURCES
  "${MATRIX_CORE}/config_service_main.cpp"
)

# Vendored BLAKE2b. Compiled as C99 — the header wraps its declarations in
# extern "C" for the C++ callers.
set(MATRIX_BLAKE2B_SOURCE "${MATRIX_CORE}/blake2b.c")
