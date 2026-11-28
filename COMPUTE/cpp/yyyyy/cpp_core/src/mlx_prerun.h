#pragma once
// The MLX pre-run memory decision, with the reading passed in. The live call
// that also evicts idle models is mlx_prerun::guard(state, agents).

#include "mlx_memory_guard.h"

namespace mlx_prerun {

inline std::string guard(const mlx_mem_guard::Config& cfg, const nlohmann::json& snap) {
    return mlx_mem_guard::refusal(cfg, snap);
}

}  // namespace mlx_prerun
