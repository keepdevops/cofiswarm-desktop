#pragma once
// The context an agent's server really serves, when the memory budget made it
// smaller than the roster's `context`. The proxy records it in the active
// config it writes for the coordinator (`served_context`, set only when lower,
// removed otherwise); the coordinator sizes prompts and synthesis input by the
// lower of the two. The roster's `context` itself is left alone: the configure
// diff rebuilds the running roster from that file, and a rewritten `context`
// would make every budgeted server read as changed and respawn.
// Header-only, json.hpp only: shared by the proxy and the coordinator.

#include "json.hpp"

#include <algorithm>
#include <map>
#include <string>

namespace served_context {

inline constexpr int kDefaultContext = 8192;  // the coordinator's default for a missing `context`

/** Tokens one request can use on a server; 0 = not known for this backend.
 *  vLLM: its --max-model-len (the group's context after the budget).
 *  llama: -c is min(context x slots, ctx_cap) and --kv-unified lets one request
 *  use all of it, so a single agent gets min(context, ctx_cap). */
inline int for_server(const std::string& backend, int context, int ctx_cap) {
    if (backend == "vllm") return context;
    if (backend == "llama") return std::min(context, ctx_cap);
    return 0;
}

/** Set `served_context` on each agent whose port serves less than its context. */
inline void annotate(nlohmann::json& agents, const std::map<int, int>& served_by_port) {
    for (auto& a : agents) {
        if (!a.is_object()) continue;
        a.erase("served_context");
        if (!a.contains("port") || !a["port"].is_number_integer()) continue;
        if (!a.contains("context") || !a["context"].is_number_integer()) continue;
        const auto it = served_by_port.find(a["port"].get<int>());
        if (it == served_by_port.end() || it->second <= 0) continue;
        if (it->second < a["context"].get<int>()) a["served_context"] = it->second;
    }
}

/** Drop it from a roster about to be saved: it belongs to one deployment. */
inline void strip(nlohmann::json& agents) {
    for (auto& a : agents)
        if (a.is_object()) a.erase("served_context");
}

/** What the coordinator should treat as the agent's context window. */
inline int effective(const nlohmann::json& a) {
    const int ctx = a.contains("context") && a["context"].is_number_integer()
        ? a["context"].get<int>() : kDefaultContext;
    const int served = a.contains("served_context") && a["served_context"].is_number_integer()
        ? a["served_context"].get<int>() : 0;
    return served > 0 ? std::min(ctx, served) : ctx;
}

}  // namespace served_context
