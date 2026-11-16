#pragma once
// Types of the per-agent fields /api/configure reads while it builds port
// groups. A mistyped one used to throw a json type_error deep in that build
// (HTTP 500 with library text) or be dropped without a word, and an
// out-of-range context went through to the spawn. handle_configure runs this
// first, before anything is killed or spawned. name/model/context presence is
// still checked by the build itself.

#include "json.hpp"
#include "json_kind.h"

#include <string>

namespace configure_agent_check {

inline constexpr int kMinContext = 512;     // same bounds as PUT /api/agents/<n>/tokens
inline constexpr int kMaxContext = 262144;

// Empty when every agent passes. An explicit null takes the default, as an
// absent key does: it is erased so later value() reads see no key.
inline std::string check_and_normalize(nlohmann::json& agents) {
    using json_kind::Kind;
    static const std::pair<const char*, Kind> fields[] = {
        {"port", Kind::Integer},         {"server_group", Kind::String},
        {"gpu_layers", Kind::Integer},   {"flash_attn", Kind::Bool},
        {"n_batch", Kind::Integer},      {"draft_max", Kind::Integer},
        {"gpu_mem_util", Kind::Number},  {"draft_model", Kind::String},
        {"coordinator", Kind::String},   {"max_concurrency", Kind::Integer},
        {"parallel", Kind::Integer},     {"ctx_cap", Kind::Integer},
    };
    for (auto& a : agents) {
        if (!a.is_object()) return "each entry in 'agents' must be an object";
        const std::string who = "Agent '" + (a.contains("name") && a["name"].is_string()
                                             ? a["name"].get<std::string>() : std::string("<unnamed>")) + "'";
        for (const auto& [field, kind] : fields) {
            if (!a.contains(field)) continue;
            if (a[field].is_null()) { a.erase(field); continue; }
            if (!json_kind::ok(a[field], kind))
                return who + ": '" + field + "' must be " + json_kind::name(kind) + ".";
            // The build reads these with get<int>(), which wraps 2^32+3002 to 3002.
            if (kind == Kind::Integer && !json_kind::in_range(a[field], INT_MIN, INT_MAX))
                return who + ": '" + field + "' is too large.";
        }
        // 0 or below means "assign one" to the build, so only the top is bounded.
        if (a.contains("port") && !json_kind::in_range(a["port"], INT_MIN, 65535))
            return who + ": 'port' must be at most 65535 (0 assigns one).";
        if (a.contains("context") && a["context"].is_number()) {
            const auto& c = a["context"];
            if (!c.is_number_integer() || c.get<long long>() < kMinContext || c.get<long long>() > kMaxContext)
                return who + ": 'context' must be a whole number from " + std::to_string(kMinContext)
                       + " to " + std::to_string(kMaxContext) + ".";
        }
    }
    return "";
}

} // namespace configure_agent_check
