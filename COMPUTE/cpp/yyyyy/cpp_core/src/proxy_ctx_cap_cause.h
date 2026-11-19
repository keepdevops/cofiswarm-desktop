#pragma once
// Words the cause of a llama server's context cap for the [Configure]
// truncation warning. A shared server's cap is the lowest ctx_cap among its
// agents (merge_group records which one), unless the memory budget lowered it
// further (proxy_apply_memory_budget sets ctx_cap_budget).

#include "proxy_configure_internal.h"

#include <string>

inline std::string ctx_cap_cause(const PortGroup& g, int wanted) {
    if (g.ctx_cap_budget)
        return "the [Budget] plan for machine memory lowered it (see the [Budget] lines above)";
    if (!g.ctx_cap_from.empty())
        return "it is " + g.ctx_cap_from + "'s ctx_cap, the lowest on this server; raise it to "
            + std::to_string(wanted) + " to give every slot its context";
    return "it is the default cap (" + std::to_string(g.ctx_cap) + ")";
}
