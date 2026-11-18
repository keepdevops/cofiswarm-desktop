#pragma once
// Host GPU presence, and the llama-server --n-gpu-layers DEFAULT derived from it.
//
// The default used to be a flat 99 for every llama group on every platform, so a
// CPU-only Linux host was told to offload all layers to a GPU it does not have.
// On a CPU-only llama.cpp build that flag is merely ignored; on a CUDA/Vulkan
// build it is an allocation failure at load. Either way the config was lying
// about the machine.
//
// Mirrors orchestration/memory_utils.py:gpu_present() — the Python
// orchestration side makes the same call for its backend choice, and the two
// must not disagree about whether this host has a GPU.
//
// Header-only on purpose: the proxy sources are listed explicitly in
// ccc_scripts/yyyyy/build_cpp_binaries.sh, and a pure predicate does not need
// a translation unit of its own.

#include <cstdlib>
#include <iostream>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

namespace gpu_detect {

// All layers offloaded — llama.cpp treats any value past the model's layer
// count as "everything", which is what 99 has always meant here.
inline constexpr int kAllLayers = 99;

inline bool path_exists(const std::string& p) {
    struct stat st {};
    return ::stat(p.c_str(), &st) == 0;
}

/** True when `name` resolves to an executable on PATH (no fork/exec). */
inline bool on_path(const std::string& name) {
    const char* raw = std::getenv("PATH");
    if (!raw) return false;
    const std::string path(raw);
    size_t start = 0;
    while (start <= path.size()) {
        size_t end = path.find(':', start);
        if (end == std::string::npos) end = path.size();
        if (end > start) {
            const std::string candidate = path.substr(start, end - start) + "/" + name;
            if (::access(candidate.c_str(), X_OK) == 0) return true;
        }
        start = end + 1;
    }
    return false;
}

inline bool detect_gpu() {
#if defined(__APPLE__)
    // Apple Silicon: Metal over unified memory. Always offload — this is the
    // path that made 99 the right default in the first place, and it is
    // unchanged by everything below.
    return true;
#else
    // Kernel device nodes are the ground truth: nvidia-smi can be installed on
    // a machine with no GPU, and absent on one that has a working driver.
    const char* devices[] = {
        "/proc/driver/nvidia/version",  // NVIDIA kernel module loaded
        "/dev/nvidiactl",               // NVIDIA control device
        "/dev/kfd",                     // AMD ROCm compute device
    };
    for (const char* d : devices) {
        if (path_exists(d)) return true;
    }
    // Containers sometimes expose the tooling before the device nodes.
    return on_path("nvidia-smi");
#endif
}

/** Cached host GPU presence. Logs the verdict once, on first call. */
inline bool gpu_present() {
    static const bool present = [] {
        const bool p = detect_gpu();
        std::cerr << "[Configure] host GPU detection: "
                  << (p ? "GPU present — llama groups default to --n-gpu-layers "
                        : "no GPU found — llama groups default to --n-gpu-layers ")
                  << (p ? kAllLayers : 0)
                  << " (override per agent with \"gpu_layers\", or globally with "
                  << "MATRIX_DEFAULT_GPU_LAYERS)" << std::endl;
        return p;
    }();
    return present;
}

/**
 * Default --n-gpu-layers for a backend when the agent config does not say.
 * An explicit per-agent "gpu_layers" still wins over this; MATRIX_DEFAULT_GPU_LAYERS
 * is the global escape hatch for builds whose GPU we cannot detect (e.g. Vulkan
 * on an iGPU, which exposes none of the device nodes above).
 */
inline int default_gpu_layers(const std::string& backend) {
    if (backend != "llama") return 0;  // mlx/vllm/docker manage their own placement
    const char* raw = std::getenv("MATRIX_DEFAULT_GPU_LAYERS");
    if (raw && *raw) {
        try {
            return std::stoi(raw);
        } catch (const std::exception&) {
            std::cerr << "[Configure] WARNING: MATRIX_DEFAULT_GPU_LAYERS='" << raw
                      << "' is not an integer; ignoring." << std::endl;
        }
    }
    return gpu_present() ? kAllLayers : 0;
}

}  // namespace gpu_detect
