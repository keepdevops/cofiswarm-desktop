// plan_vllm_shares: see vllm_budget.h for the rules.

#include "vllm_budget.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace {

constexpr double kGiB = 1024.0 * 1024.0 * 1024.0;
// Utilisation goes to vLLM as "%.2f" and is rounded UP, so each calculated
// server can take up to this much more than its exact need.
constexpr double kUtilStep = 0.01;

std::string gb(double bytes) {
    char b[32];
    std::snprintf(b, sizeof(b), "%.1f GB", bytes / kGiB);
    return b;
}

double round_up_util(double x) { return std::ceil(x / kUtilStep - 1e-9) * kUtilStep; }

double need_bytes(const VllmGroup& g, int len) {
    return g.weight_bytes + kVllmOverheadBytes
        + g.kv_bytes_per_token * std::max(1, g.slots) * static_cast<double>(len);
}

}  // namespace

std::map<int, VllmDecision> plan_vllm_shares(const std::vector<VllmGroup>& groups,
                                             double vram_bytes, double cap) {
    std::map<int, VllmDecision> out;
    if (vram_bytes <= 0) {
        for (const auto& g : groups) {
            const bool roster = g.explicit_util >= 0;
            out[g.port] = {roster ? g.explicit_util : kVllmDefaultUtil, g.requested_len, false, false,
                           roster ? "card VRAM unknown; roster share kept"
                                  : "card VRAM unknown; default share, not sized"};
        }
        return out;
    }

    double fixed_util = 0;
    std::vector<const VllmGroup*> calc;
    for (const auto& g : groups) {
        if (g.explicit_util >= 0) {
            out[g.port] = {g.explicit_util, g.requested_len, false, false, "roster gpu_mem_util kept"};
            fixed_util += g.explicit_util;
        } else if (g.weight_bytes <= 0 || g.kv_bytes_per_token <= 0) {
            out[g.port] = {kVllmDefaultUtil, g.requested_len, false, false,
                           "model shape unknown; default share, not sized"};
            fixed_util += kVllmDefaultUtil;
        } else {
            calc.push_back(&g);
        }
    }
    if (calc.empty()) return out;

    const double budget = (cap - fixed_util - kUtilStep * static_cast<double>(calc.size())) * vram_bytes;
    double base = 0, kv_req = 0;
    for (const auto* g : calc) {
        base += need_bytes(*g, 0);
        kv_req += need_bytes(*g, g->requested_len) - need_bytes(*g, 0);
    }
    if (base > budget) {
        for (const auto* g : calc)
            out[g->port] = {0, g->requested_len, false, true,
                            "weights + overhead " + gb(base) + " exceed the card's vLLM budget "
                                + gb(std::max(0.0, budget))};
        return out;
    }

    const double room = budget - base;
    const double f = kv_req > room ? room / kv_req : 1.0;
    std::map<int, int> len;
    double kv_used = 0;
    for (const auto* g : calc) {
        int l = g->requested_len;
        if (f < 1.0) {
            const int floor_len = std::min(kVllmMinLen, g->requested_len);
            l = static_cast<int>(g->requested_len * f) / kVllmLenStep * kVllmLenStep;
            l = std::max(l, floor_len);
        }
        len[g->port] = l;
        kv_used += need_bytes(*g, l) - need_bytes(*g, 0);
    }
    if (kv_used > room) {
        for (const auto* g : calc)
            out[g->port] = {0, len[g->port], false, true,
                            "context: KV for " + std::to_string(len[g->port]) + " tokens does not fit beside "
                                + gb(base) + " of weights + overhead in " + gb(budget)};
        return out;
    }
    for (const auto* g : calc) {
        const int l = len[g->port];
        const bool shrunk = l < g->requested_len;
        out[g->port] = {round_up_util(need_bytes(*g, l) / vram_bytes), l, shrunk, false,
                        shrunk ? "length reduced to fit the card" : "fits"};
    }
    return out;
}
