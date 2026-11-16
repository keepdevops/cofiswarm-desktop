#pragma once
// The GPU memory pool the memory budget plans against, on every OS, from one
// rule: the planner (proxy_memory_budget_apply.cpp) and `proxy
// --print-gpu-budget` (read by `cofiswarm-desktop models`) both use it, so the
// CLI's fit check can never disagree with what configure enforces.
//
//   Apple  : the GPU limit (MATRIX_GPU_LIMIT_MB > iogpu.wired_limit_mb > Metal);
//            it is a cap on host RAM, so shares_host_ram. Unknown -> none.
//   Linux  : MATRIX_GPU_LIMIT_MB as-is, else the NVIDIA cards' total minus
//            kVramMarginBytes (llama's --fit-target). Neither -> none.
// Never keyed on chip or card name.

#include "gpu_memory_limit.h"

#include <string>

struct VramPool {
    double bytes = 0;            // usable for weights + KV
    double total_bytes = 0;      // the pool's size (vLLM's utilisation is a share of it)
    std::string source = "none"; // "env" | "sysctl" | "metal" | "nvidia" | "none"
    bool shares_host_ram = false;
};

/** Pure: the pool from a resolved GPU limit and the NVIDIA total (0 = none). */
VramPool vram_pool_from(const GpuLimit& limit, double nvidia_bytes, bool apple);

/** Total memory of every NVIDIA GPU in bytes; 0 with no driver or nvidia-smi. */
double nvidia_vram_bytes();

/** This machine's pool (Apple vs Linux chosen at compile time). */
VramPool this_machine_vram_pool();

/** {"gpu_bytes", "total_bytes", "source", "shares_host_ram"} for --print-gpu-budget. */
std::string gpu_budget_json();
