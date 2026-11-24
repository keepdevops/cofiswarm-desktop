#pragma once
// The memory budget as the plan answer reports it, so the UI shows the proxy's
// numbers instead of computing its own. Pure: Plan + the pools and groups that
// produced it in, JSON out. Band on the tightest known pool:
//   projected = weights (+ per-server overhead) + KV + engine reservations
//   ratio = projected / usable;  > 0.95 high, > 0.85 medium, else low.
// A pool that holds groups or reservations but is unmeasured makes the whole
// budget unknown (host_known false): the ram pool's ~0 ratio must not read as "low".
// reason: "" when the budget is real, "nothing to size", or "unknown host"
// (the apply step sets "off" when MATRIX_MEMORY_BUDGET turns the budget off).

#include "json.hpp"
#include "proxy_memory_budget.h"

#include <map>
#include <string>
#include <vector>

namespace memory_budget {

// A non-llama engine that holds memory up front (MLX weights, vLLM's slice):
// one row of its own, since the plan does not size it.
struct Reserved {
    int port = 0;
    std::string pool;     // the pool its reservation counts against
    std::string backend;  // "mlx" | "vllm"
    std::string model;
    std::vector<std::string> agents;
    double bytes = 0;
};

// Display name of a model: last path component, ".gguf" dropped. Other dots stay
// (an MLX directory is "Qwen2.5-14B-Instruct-4bit").
inline std::string model_label(std::string p) {
    while (p.size() > 1 && p.back() == '/') p.pop_back();
    if (const auto sl = p.rfind('/'); sl != std::string::npos) p = p.substr(sl + 1);
    if (p.size() > 5 && p.compare(p.size() - 5, 5, ".gguf") == 0) p.resize(p.size() - 5);
    return p;
}

// The user's choice: warn later than the old UI's 0.78/0.92, still before the proxy refuses at 1.0 of usable.
inline constexpr double kBandHighRatio = 0.95;
inline constexpr double kBandMediumRatio = 0.85;

inline nlohmann::json report(const Plan& plan, const std::map<std::string, Pool>& pools,
                             const std::vector<Group>& groups,
                             const std::vector<Reserved>& reserved = {}) {
    using nlohmann::json;
    constexpr double kGiB = 1024.0 * 1024.0 * 1024.0;
    json out = {{"band", "low"}, {"host_known", false}, {"tight_pool", ""},
                {"projected_gb", 0.0}, {"budget_gb", 0.0},
                {"pools", json::object()}, {"groups", json::array()},
                {"reason", groups.empty() && reserved.empty() ? "nothing to size" : ""}};
    double best_ratio = -1;
    bool unmeasured = false;  // a pool with groups or reservations that cannot be sized
    for (const auto& [name, s] : plan.pools) {
        const auto pit = pools.find(name);
        if (pit == pools.end()) continue;
        const Pool& pool = pit->second;
        const double reserved = pool.reserved_bytes;
        out["pools"][name] = {{"usable_gb", pool.usable_bytes / kGiB},
                              {"weights_gb", (s.weights_bytes + reserved) / kGiB},
                              {"kv_gb", s.kv_bytes / kGiB}};
        if (!s.known || pool.usable_bytes <= 0) {
            bool holds = pool.reserved_bytes > 0;
            for (const auto& g : groups) holds = holds || g.pool == name;
            if (holds) unmeasured = true;
            continue;
        }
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
    if (unmeasured) {
        out["host_known"] = false;
        out["tight_pool"] = "";
        out["projected_gb"] = 0.0;
        out["budget_gb"] = 0.0;
        out["band"] = "low";
        out["reason"] = "unknown host";
    } else if (!out["host_known"].get<bool>() && out["reason"] == "") {
        out["reason"] = "unknown host";
    }
    for (const auto& g : groups) {
        const auto d = plan.groups.find(g.port);
        if (d == plan.groups.end()) continue;
        out["groups"].push_back({{"port", g.port}, {"pool", g.pool},
            {"model", model_label(g.model)}, {"backend", g.backend}, {"agents", g.agents},
            {"weights_gb", g.weight_bytes / kGiB},
            {"kv_gb", d->second.ctx * g.kv_bytes_per_token / kGiB},
            {"ctx", d->second.ctx}, {"requested_ctx", g.requested_ctx},
            {"shrunk", d->second.shrunk}, {"note", d->second.note}});
    }
    for (const auto& r : reserved)
        out["groups"].push_back({{"port", r.port}, {"pool", r.pool}, {"backend", r.backend},
            {"model", model_label(r.model)}, {"agents", r.agents},
            {"weights_gb", r.bytes / kGiB}, {"kv_gb", 0.0}, {"ctx", nullptr},
            {"requested_ctx", nullptr}, {"shrunk", false}, {"reserved", true},
            {"note", "reserved by the engine"}});
    return out;
}

}  // namespace memory_budget
