// proxy_apply_vllm_budget: see proxy_vllm_budget_apply.h.

#include "proxy_vllm_budget_apply.h"
#include "vllm_budget.h"
#include "vllm_model_shape.h"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <vector>

namespace {

std::string short_model(const std::string& p) {
    std::string s = p;
    while (!s.empty() && s.back() == '/') s.pop_back();
    const auto sl = s.rfind('/');
    return sl == std::string::npos ? s : s.substr(sl + 1);
}

std::string util_str(double u) {
    char b[16];
    std::snprintf(b, sizeof(b), "%.2f", u);
    return b;
}

}  // namespace

double vllm_cap_from_env(const char* value) {
    if (!value || !*value) return kVllmDefaultCap;
    char* end = nullptr;
    const double v = std::strtod(value, &end);
    if (end == value || *end != '\0' || !(v > 0)) {
        std::cerr << "[Budget] MATRIX_VLLM_MAX_UTIL=" << value << " is not a number — using "
                  << kVllmDefaultCap << "\n";
        return kVllmDefaultCap;
    }
    return std::clamp(v, 0.50, 0.98);
}

std::string proxy_apply_vllm_budget(std::map<int, PortGroup>& pgs, double vram_total_bytes,
                                    double& reserved_bytes, bool log) {
    std::vector<VllmGroup> groups;
    for (const auto& [port, g] : pgs) {
        if (g.backend != "vllm") continue;
        VllmGroup v;
        v.port = port;
        v.slots = std::max(1, g.parallel > 0 ? g.parallel : static_cast<int>(g.names.size()));
        v.requested_len = g.context;
        v.explicit_util = g.gpu_mem_util_explicit ? g.gpu_mem_util : -1;
        if (!g.gpu_mem_util_explicit) {
            const VllmShape s = read_vllm_shape(g.model, vllm_fp8_kv(g.extra_args));
            if (s.ok) {
                v.weight_bytes = s.weight_bytes;
                v.kv_bytes_per_token = s.kv_bytes_per_token;
            } else if (log) {
                std::cerr << "[Budget] vLLM :" << port << " cannot size " << short_model(g.model) << " ("
                          << s.error << ") — default gpu_mem_util " << kVllmDefaultUtil << "\n";
            }
        }
        groups.push_back(v);
    }
    if (groups.empty()) return "";

    const double cap = vllm_cap_from_env(std::getenv("MATRIX_VLLM_MAX_UTIL"));
    const auto plan = plan_vllm_shares(groups, vram_total_bytes, cap);
    std::string refusal;
    for (const auto& v : groups) {
        PortGroup& g = pgs[v.port];
        const VllmDecision& d = plan.at(v.port);
        if (d.refused) {
            refusal += std::string(refusal.empty() ? "" : "; ") + "vLLM: " + short_model(g.model) + " — " + d.note;
        } else {
            g.gpu_mem_util = static_cast<float>(d.util);
            g.context = d.max_len;
            reserved_bytes += d.util * vram_total_bytes;
        }
        if (log)
            std::cout << "[Budget] vLLM :" << v.port << " " << short_model(g.model) << " util "
                      << (d.refused ? std::string("-") : util_str(d.util)) << " ("
                      << (v.explicit_util >= 0 ? "roster" : "calculated") << ") len " << v.requested_len
                      << " -> " << d.max_len << " — " << d.note << "\n";
    }
    if (!refusal.empty())
        refusal += ". Use a smaller (AWQ/GPTQ) model, run fewer vLLM servers, raise "
                   "MATRIX_VLLM_MAX_UTIL, or set MATRIX_MEMORY_BUDGET=off to launch anyway.";
    return refusal;
}
