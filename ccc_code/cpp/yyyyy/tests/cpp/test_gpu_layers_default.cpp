// Fix 4: the llama --n-gpu-layers DEFAULT must follow the host, not a flat 99.
// A CPU-only Linux box was told to offload every layer to a GPU it does not
// have. Pins: backend gating, the MATRIX_DEFAULT_GPU_LAYERS override, Apple's
// unchanged always-offload behaviour, and self-consistency with gpu_present().

#include "gpu_detect.h"

#include <cassert>
#include <cstdlib>
#include <iostream>

int main() {
    using gpu_detect::default_gpu_layers;
    using gpu_detect::gpu_present;
    using gpu_detect::kAllLayers;

    unsetenv("MATRIX_DEFAULT_GPU_LAYERS");

    // Non-llama backends place their own weights — always 0, GPU or not.
    assert(default_gpu_layers("mlx") == 0);
    assert(default_gpu_layers("vllm") == 0);
    assert(default_gpu_layers("docker") == 0);
    assert(default_gpu_layers("docker-vllm") == 0);

    // llama tracks the host: all layers when a GPU is present, none when not.
    const int llama_default = default_gpu_layers("llama");
    assert(llama_default == (gpu_present() ? kAllLayers : 0));
    assert(llama_default == kAllLayers || llama_default == 0);

#if defined(__APPLE__)
    // Metal over unified memory — Apple Silicon behaviour is unchanged by the fix.
    assert(gpu_present());
    assert(llama_default == kAllLayers);
#endif

    // Global escape hatch for GPUs we cannot detect (Vulkan on an iGPU, etc).
    setenv("MATRIX_DEFAULT_GPU_LAYERS", "35", 1);
    assert(default_gpu_layers("llama") == 35);
    assert(default_gpu_layers("mlx") == 0);  // backend gate still wins

    // Explicitly pinning 0 must be honoured, not treated as "unset".
    setenv("MATRIX_DEFAULT_GPU_LAYERS", "0", 1);
    assert(default_gpu_layers("llama") == 0);

    // Garbage falls back to host detection instead of crashing or yielding 0.
    setenv("MATRIX_DEFAULT_GPU_LAYERS", "not-a-number", 1);
    assert(default_gpu_layers("llama") == llama_default);

    // Empty is "unset".
    setenv("MATRIX_DEFAULT_GPU_LAYERS", "", 1);
    assert(default_gpu_layers("llama") == llama_default);
    unsetenv("MATRIX_DEFAULT_GPU_LAYERS");

    // Cached detection is stable across calls.
    assert(gpu_present() == gpu_present());

    std::cout << "✅ test_gpu_layers_default: all assertions passed"
              << " (host GPU: " << (gpu_present() ? "yes" : "no")
              << ", llama default: " << llama_default << ")\n";
    return 0;
}
