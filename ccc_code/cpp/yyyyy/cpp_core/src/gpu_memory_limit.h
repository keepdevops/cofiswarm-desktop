#pragma once
// How much memory the GPU may use, for the memory budget.
//
// On Apple Silicon the GPU shares host RAM, but macOS caps what Metal may wire:
// Metal's recommendedMaxWorkingSetSize, which an admin can raise with
// `sysctl iogpu.wired_limit_mb`. That cap is the Mac's equivalent of a discrete
// card's VRAM. It is about 2/3 of RAM on small Macs and 78% on a 36 GB M3 Max,
// so a fixed ratio of total RAM is right on one machine only.
//
// Precedence: MATRIX_GPU_LIMIT_MB (test hook / escape hatch), then
// iogpu.wired_limit_mb when > 0, then Metal, then unknown (bytes 0).
// Never keyed on chip name.

#include <string>

struct GpuLimit {
    double bytes = 0;            // 0 = unknown
    std::string source = "none"; // "env" | "sysctl" | "metal" | "none"
};

/** Pure precedence over the three inputs. <= 0 or unparsable counts as absent. */
GpuLimit resolve_gpu_limit(const char* env_mb, long sysctl_mb, double metal_bytes);

/** Metal's recommendedMaxWorkingSetSize in bytes; 0 off Apple or on any failure (logged). */
double metal_recommended_working_set();

/** The machine's limit, read once per process (plans must be deterministic). */
GpuLimit gpu_memory_limit();
