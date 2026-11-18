#pragma once
// A CPU pin is `--device none` in an agent's extra_args (usually with
// gpu_layers 0). It exists to keep a model OFF a discrete GPU's limited VRAM —
// the stock roster pins foreman and reasoner because the full roster does not
// fit a small discrete GPU. On unified memory (Apple Silicon) the GPU and CPU share one
// pool, so the pin frees nothing and only runs the model on the slower device:
// R1-14B measured 12 tok/s pinned on an M3. The memory budget lifts it there.

#include <string>
#include <vector>

namespace cpu_pin {

/** True when extra_args carries `--device none` / `-dev none`. */
inline bool is_pinned(const std::vector<std::string>& extra_args) {
    for (size_t i = 0; i + 1 < extra_args.size(); ++i)
        if ((extra_args[i] == "--device" || extra_args[i] == "-dev") && extra_args[i + 1] == "none")
            return true;
    return false;
}

/**
 * Remove every `--device none` pair and offload all layers instead. Returns
 * whether anything changed. Other extra_args are kept in order.
 */
inline bool lift(std::vector<std::string>& extra_args, int& gpu_layers, int all_layers) {
    if (!is_pinned(extra_args)) return false;
    std::vector<std::string> kept;
    for (size_t i = 0; i < extra_args.size(); ++i) {
        const bool flag = extra_args[i] == "--device" || extra_args[i] == "-dev";
        if (flag && i + 1 < extra_args.size() && extra_args[i + 1] == "none") { ++i; continue; }
        kept.push_back(extra_args[i]);
    }
    extra_args.swap(kept);
    gpu_layers = all_layers;
    return true;
}

}  // namespace cpu_pin
