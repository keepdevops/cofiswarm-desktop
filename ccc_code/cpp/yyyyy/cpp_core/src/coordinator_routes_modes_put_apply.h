#pragma once
#include "json.hpp"
#include <set>
#include <string>

using json = nlohmann::json;

namespace modes_put_apply {

inline void apply_string_option(const json& body, json& config,
                                 const char* key, bool present)
{
    if (!present) return;
    if (body[key].is_null() || body[key].get<std::string>().empty())
        config.erase(key);
    else
        config[key] = body[key].get<std::string>();
}

inline void apply_synthesizer(const json& body, json& config,
                               const std::set<std::string>& active_names,
                               std::string& unknown_synth_out)
{
    if (body["synthesizer"].is_null() || body["synthesizer"].get<std::string>().empty()) {
        config.erase("synthesizer");
    } else {
        const std::string sn = body["synthesizer"].get<std::string>();
        if (active_names.count(sn)) config["synthesizer"] = sn;
        else unknown_synth_out = sn;
    }
}

// Normalized {from,to} topology edges plus the ones that referenced unknown
// agents (echoed back so the UI can flag stale relationships). Shared by the
// PUT apply path and the response builder so validation lives in one place.
struct NormalizedEdges {
    json normalized = json::array();
    json unknown    = json::array();
};

// Validate a raw edges array against the active roster: keep only object
// entries with string from/to that both name active agents, drop self-loops,
// and de-duplicate identical directed pairs. Everything else is reported in
// `unknown` (referenced a non-active agent).
inline NormalizedEdges normalize_edges(const json& edges_arr,
                                        const std::set<std::string>& active_names)
{
    NormalizedEdges r;
    if (!edges_arr.is_array()) return r;
    std::set<std::string> seen;
    for (const auto& e : edges_arr) {
        if (!e.is_object() || !e.contains("from") || !e.contains("to")
            || !e["from"].is_string() || !e["to"].is_string()) continue;
        const std::string f = e["from"].get<std::string>();
        const std::string t = e["to"].get<std::string>();
        if (f == t) continue; // no self-loops
        if (active_names.count(f) && active_names.count(t)) {
            const std::string key = f + '\x1f' + t; // unit-separator can't appear in a name
            if (seen.insert(key).second)
                r.normalized.push_back(json{{"from", f}, {"to", t}});
        } else {
            r.unknown.push_back(json{{"from", f}, {"to", t}});
        }
    }
    return r;
}

// Store the per-mode execution-graph edges. `edges:null` clears the override;
// an array that normalizes to nothing also clears it (mirrors apply_order).
inline void apply_edges(const json& body, json& config,
                         const std::set<std::string>& active_names)
{
    if (body["edges"].is_null()) { config.erase("edges"); return; }
    const auto ne = normalize_edges(body["edges"], active_names);
    if (ne.normalized.empty()) config.erase("edges");
    else config["edges"] = ne.normalized;
}

inline void apply_order(const json& body, json& config,
                         const std::string& mode_name,
                         const std::set<std::string>& active_names)
{
    if (mode_name != "pipeline") return;
    if (body["order"].is_null()) {
        config.erase("order");
    } else {
        json normalized_order = json::array();
        for (const auto& item : body["order"]) {
            if (!item.is_string()) continue;
            const std::string n = item.get<std::string>();
            if (active_names.count(n)) normalized_order.push_back(n);
        }
        if (normalized_order.empty()) config.erase("order");
        else config["order"] = normalized_order;
    }
}

} // namespace modes_put_apply
