#pragma once
// A history entry is {agent_name: output_text, ...} plus bookkeeping fields:
// prompt, temperature, timestamp, and every "_"-prefixed key (_mode, _final,
// _meta, _session_id, _run_id, _orchestrate, ...).
//
// This used to be decided in four places that disagreed. The follow-up context
// builder decided nowhere at all, so a streaming run's session record — which
// stored the whole entry as its "agents" — fed `prompt: ...`, `_run_id: ...`
// and `_mode: ...` to the models as "Other previous agent notes" (103 of 195
// saved runs on the dev machine). One predicate now, used by every reader and
// writer.

#include "json.hpp"

#include <string>

inline bool is_entry_bookkeeping_key(const std::string& key) {
    return key.empty() || key[0] == '_'
        || key == "prompt" || key == "temperature" || key == "timestamp";
}

/** The agent outputs of an entry: string values under non-bookkeeping keys. */
inline nlohmann::json entry_agent_outputs(const nlohmann::json& entry) {
    nlohmann::json out = nlohmann::json::object();
    if (!entry.is_object()) return out;
    for (auto it = entry.begin(); it != entry.end(); ++it)
        if (!is_entry_bookkeeping_key(it.key()) && it.value().is_string())
            out[it.key()] = it.value();
    return out;
}
