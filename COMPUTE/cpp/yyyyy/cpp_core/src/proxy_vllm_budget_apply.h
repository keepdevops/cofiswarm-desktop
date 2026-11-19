#pragma once
// Applies the vLLM GPU budget (vllm_budget.h) to the roster's vLLM port groups,
// before spawn: each group's gpu_mem_util and context (spawned as
// --gpu-memory-utilization and --max-model-len) become the planned values.
// Called by proxy_apply_memory_budget on Linux, so the diff's re-plan of the
// running roster sees the same numbers and an unchanged roster does not respawn.

#include "proxy_configure_internal.h"

#include <map>
#include <string>

/**
 * Plan every "vllm" group against vram_total_bytes and add the planned slices
 * to reserved_bytes (the VRAM the llama budget must leave alone). Other
 * backends are untouched. Returns "" or a refusal naming each model that
 * cannot fit; configure rejects with it before spawning anything.
 * One [Budget] vLLM line per server when log is true.
 */
std::string proxy_apply_vllm_budget(std::map<int, PortGroup>& pgs, double vram_total_bytes,
                                    double& reserved_bytes, bool log);

/** MATRIX_VLLM_MAX_UTIL: the cap on all vLLM shares, clamped to 0.50..0.98; unset or invalid = 0.90. */
double vllm_cap_from_env(const char* value);
