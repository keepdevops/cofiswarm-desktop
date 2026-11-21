#pragma once
// The memory budget as the plan answer reports it, so the UI shows the proxy's
// numbers instead of computing its own. Pure: Plan + the pools and groups that
// produced it in, JSON out. Band on the tightest known pool:
//   projected = weights (+ per-server overhead) + KV + engine reservations
//   ratio = projected / usable;  > 0.92 high, > 0.78 medium, else low.

#include "json.hpp"
#include "proxy_memory_budget.h"

#include <map>
#include <string>
#include <vector>

namespace memory_budget {

inline constexpr double kBandHighRatio = 0.92;  // refuse-level: the UI's RAM_BLOCK_RATIO
inline constexpr double kBandMediumRatio = kRamUsableRatio;  // 0.78: the UI's RAM_WARN_RATIO

inline nlohmann::json report(const Plan& plan, const std::map<std::string, Pool>& pools,
                             const std::vector<Group>& groups) {
    using nlohmann::json;
    constexpr double kGiB = 1024.0 * 1024.0 * 1024.0;
    json out = {{"band", "low"}, {"host_known", false}, {"tight_pool", ""},
                {"projected_gb", 0.0}, {"budget_gb", 0.0},
                {"pools", json::object()}, {"groups", json::array()}};
    double best_ratio = -1;
    for (const auto& [name, s] : plan.pools) {
        const auto pit = pools.find(name);
        if (pit == pools.end()) continue;
        const Pool& pool = pit->second;
        const double reserved = pool.reserved_bytes;
        out["pools"][name] = {{"usable_gb", pool.usable_bytes / kGiB},
                              {"weights_gb", (s.weights_bytes + reserved) / kGiB},
                              {"kv_gb", s.kv_bytes / kGiB}};
        if (!s.known || pool.usable_bytes <= 0) continue;
        const double projected = s.weights_bytes + s.kv_bytes + reserved;
        const double ratio = projected / pool.usable_bytes;
        if (ratio <= best_ratio) continue;
        best_ratio = ratio;
        out["host_known"] = true;
        out["tight_pool"] = name;
        out["projected_gb"] = projected / kGiB;
        out["budget_gb"] = pool.usable_bytes / kGiB;
        out["band"] = ratio > kBandHighRatio ? "high" : ratio > kBandMediumRatio ? "medium" : "low";
    }
    for (const auto& g : groups) {
        const auto d = plan.groups.find(g.port);
        if (d == plan.groups.end()) continue;
        out["groups"].push_back({{"port", g.port}, {"pool", g.pool},
            {"weights_gb", g.weight_bytes / kGiB},
            {"kv_gb", d->second.ctx * g.kv_bytes_per_token / kGiB},
            {"ctx", d->second.ctx}, {"requested_ctx", g.requested_ctx},
            {"shrunk", d->second.shrunk}, {"note", d->second.note}});
    }
    return out;
}

}  // namespace memory_budget
