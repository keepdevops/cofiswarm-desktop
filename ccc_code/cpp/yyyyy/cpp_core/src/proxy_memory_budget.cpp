#include "proxy_memory_budget.h"

#include <algorithm>
#include <cmath>
#include <sstream>

namespace memory_budget {

namespace {

constexpr double kMiB = 1024.0 * 1024.0;

std::string gb(double bytes) {
    std::ostringstream s;
    s.precision(1);
    s << std::fixed << bytes / (1024.0 * kMiB) << " GB";
    return s.str();
}

int round_down(int v, int step) { return std::max(step, (v / step) * step); }

}  // namespace

double gpu_resident_bytes(double file_bytes, int gpu_layers, int n_layer) {
    if (gpu_layers <= 0) return 0;
    if (n_layer <= 0 || gpu_layers >= n_layer) return file_bytes;
    return file_bytes * static_cast<double>(gpu_layers) / static_cast<double>(n_layer);
}

Plan plan_memory_budget(const std::vector<Group>& groups,
                        const std::map<std::string, Pool>& pools) {
    Plan plan;
    for (const auto& g : groups)
        plan.groups[g.port] = {g.requested_ctx, -1, false, ""};

    // 1. Context, per pool: shrink every sizable group by one shared factor
    //    when the pool cannot hold the KV the roster asks for.
    for (const auto& [name, pool] : pools) {
        PoolSummary& sum = plan.pools[name];
        sum.known = pool.total_bytes > 0;
        sum.usable_bytes = pool.usable_bytes - pool.reserved_bytes;
        std::vector<const Group*> members;
        for (const auto& g : groups) {
            if (g.pool != name) continue;
            members.push_back(&g);
            sum.weights_bytes += g.weight_bytes + kServerOverheadBytes;
            sum.kv_requested_bytes += g.requested_ctx * g.kv_bytes_per_token;
        }
        if (!sum.known) {
            for (const Group* g : members)
                plan.groups[g->port].note = name + " total unknown — context as requested";
            continue;
        }
        const double kv_avail = sum.usable_bytes - sum.weights_bytes;
        // usable_bytes already has reservations (MLX weights, vLLM) taken out.
        sum.weights_exceed = (!members.empty() || pool.reserved_bytes > 0)
            && sum.weights_bytes > sum.usable_bytes;
        const std::string over_note = "weights alone exceed the " + name + " budget ("
            + gb(sum.weights_bytes + pool.reserved_bytes) + " > " + gb(pool.usable_bytes) + ")";
        const double factor = sum.kv_requested_bytes <= 0 ? 1.0
            : std::clamp(kv_avail / sum.kv_requested_bytes, 0.0, 1.0);
        for (const Group* g : members) {
            Decision& d = plan.groups[g->port];
            if (sum.weights_exceed) {
                const int floor_ctx = std::min(g->requested_ctx, g->slots * kMinCtxPerSlot);
                d.ctx = g->kv_bytes_per_token > 0 ? floor_ctx : g->requested_ctx;
                d.shrunk = d.ctx < g->requested_ctx;
                d.note = over_note;
            } else if (g->kv_bytes_per_token <= 0) {
                d.note = "KV geometry unknown — context as requested";
            } else if (factor < 1.0) {
                const int floor_ctx = std::min(g->requested_ctx, g->slots * kMinCtxPerSlot);
                const int scaled = static_cast<int>(std::floor(g->requested_ctx * factor));
                d.ctx = std::max(floor_ctx, std::min(g->requested_ctx, round_down(scaled, kCtxStep)));
                d.shrunk = d.ctx < g->requested_ctx;
                d.note = kv_avail <= 0
                    ? "weights alone exceed the " + name + " budget — context at its floor"
                    : "shrunk to fit " + gb(kv_avail) + " of KV in " + name;
            } else {
                d.note = "fits";
            }
            sum.kv_bytes += d.ctx * g->kv_bytes_per_token;
        }
    }

    // 2. Prompt cache: host RAM left after the RAM pool's weights and KV, shared
    //    by every llama server (GPU ones too: the prompt cache is host memory).
    auto ram = pools.find("ram");
    if (ram == pools.end() || ram->second.total_bytes <= 0) return plan;
    const PoolSummary& rs = plan.pools["ram"];
    double left = rs.usable_bytes - rs.weights_bytes - rs.kv_bytes;
    // A pool that is a cap on host RAM (Mac GPU) spends the same memory.
    for (const auto& [name, pool] : pools) {
        if (!pool.shares_host_ram || name == "ram") continue;
        const PoolSummary& ps = plan.pools[name];
        left -= ps.weights_bytes + ps.kv_bytes + pool.reserved_bytes;
    }
    int sharing = 0;
    for (const auto& g : groups) {
        if (g.fixed_cache_ram_mib >= 0) left -= g.fixed_cache_ram_mib * kMiB;
        else ++sharing;
    }
    int each = 0;
    if (sharing > 0 && left > 0) {
        each = static_cast<int>(left / sharing / kMiB);
        each = std::min(kMaxCacheRamMib, (each / kCacheRamStepMib) * kCacheRamStepMib);
    }
    for (const auto& g : groups)
        if (g.fixed_cache_ram_mib < 0) plan.groups[g.port].cache_ram_mib = each;
    return plan;
}

}  // namespace memory_budget
