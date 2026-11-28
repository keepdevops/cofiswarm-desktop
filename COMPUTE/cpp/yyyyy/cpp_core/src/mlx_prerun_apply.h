#pragma once
// Before a run that includes an MLX agent: reclaim idle resident models when
// pressure is high, refuse when free unified memory is under the guard, then
// drop idle MLX sessions and idle in-process models. No MLX agent → "".

#include "mlx_prerun.h"
#include "agent.h"
#include "coordinator_context.h"

#include <iostream>
#include <string>
#include <vector>

#ifdef MATRIX_MLX_NATIVE_COORD
#include "mlx_session_store.h"
#endif
#ifdef MATRIX_MLX_INPROC
#include "model_registry.h"
#endif

namespace mlx_prerun {

inline std::string guard(CoordinatorState& st, const std::vector<Agent>& agents) {
    bool any = false;
    for (const Agent& a : agents)
        if (a.engine == "mlx") any = true;
    if (!any) return "";

#ifdef MATRIX_MLX_INPROC
    if (mlx_mem_guard::pressure_exceeds(st.mlx_memory_guard_config))
        model_mem::ModelRegistry::instance().evict_idle(60);
#endif
    const std::string why = mlx_mem_guard::refusal(
        st.mlx_memory_guard_config, host_memory_snapshot());
    if (!why.empty()) {
        std::cerr << "❌ [mlx-prerun] " << why << std::endl;
        return why;
    }
#ifdef MATRIX_MLX_NATIVE_COORD
    mlx_sessions().cleanup_idle();
#endif
#ifdef MATRIX_MLX_INPROC
    model_mem::ModelRegistry::instance().evict_idle(model_mem::model_idle_secs());
#endif
    return "";
}

}  // namespace mlx_prerun
