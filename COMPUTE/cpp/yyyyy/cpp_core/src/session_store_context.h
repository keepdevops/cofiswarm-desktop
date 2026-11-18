#pragma once
#include <iostream>
#include "session_store.h"
#include "session_store_text.h"
#include "run_entry_keys.h"
#include <sstream>

namespace session_ctx {

// Below this after the marker, trim_block keeps only the start of the header.
constexpr size_t MIN_USEFUL_CONTEXT_CHARS = 320;
// Room for trim_block's "[...compacted: omitted N chars...]" line.
constexpr size_t TRIM_MARKER_CHARS = 64;

inline SessionContinuation build(
        const nlohmann::json& sessions,
        const std::string& session_id,
        const std::string& followup,
        const nlohmann::json& context_policy,
        const nlohmann::json* prev) {
    using json = nlohmann::json;
    SessionContinuation out;

    const size_t max_context_chars = context_policy.value("max_context_chars", 24000);
    const std::string target_agent = context_policy.value("target_agent", std::string("programmer"));
    const bool include_final    = include_name(context_policy, "final");
    const bool include_original = include_name(context_policy, "original_prompt");
    const bool include_target   = include_name(context_policy, target_agent);
    bool compacted = false;

    const std::string original = first_prompt_for_session(sessions, session_id);
    std::ostringstream os;
    os << "You are continuing an existing Matrix Swarm session. "
       << "Use the prior context below, then answer the new follow-up. "
       << "Do not restart from scratch unless the follow-up asks you to.\n";

    if (include_original) {
        const size_t budget = max_context_chars / 5;
        compacted = compacted || original.size() > budget;
        append_section(os, "Original user request", trim_block(original, budget));
    }
    if (include_final) {
        const std::string final = json_string(*prev, "final");
        const size_t budget = max_context_chars / 4;
        compacted = compacted || final.size() > budget;
        append_section(os, "Previous final answer", trim_block(final, budget));
    }
    if (prev->contains("agents") && (*prev)["agents"].is_object()) {
        const json& agents = (*prev)["agents"];
        if (include_target && agents.contains(target_agent) && agents[target_agent].is_string()) {
            const std::string target = agents[target_agent].get<std::string>();
            const size_t budget = max_context_chars / 2;
            compacted = compacted || target.size() > budget;
            append_section(os, "Previous " + target_agent + " answer", trim_block(target, budget));
        }
        std::ostringstream summary;
        for (auto it = agents.begin(); it != agents.end(); ++it) {
            // Bookkeeping keys are not agent notes. Runs saved before the
            // streaming writer was fixed still carry them (prompt, _run_id, ...).
            if (it.key() == target_agent || !it.value().is_string()
                || is_entry_bookkeeping_key(it.key())) continue;
            compacted = compacted || it.value().get<std::string>().size() > 900;
            summary << "- " << it.key() << ": "
                    << first_lines(it.value().get<std::string>(), 3, 900) << "\n";
        }
        append_section(os, "Other previous agent notes", summary.str());
    }

    // The follow-up is what the user just asked, so it is never cut: the budget
    // only decides how much older context travels with it. A follow-up too long
    // for the model then gets the engine's clear refusal, not a chopped prompt.
    const std::string request = "\n\n## User follow-up\n" + followup
        + "\n\nContinue from the previous answer. Add concrete detail and preserve useful prior work.";
    const size_t room = max_context_chars > request.size() ? max_context_chars - request.size() : 0;
    std::string context = os.str();
    std::string built;
    if (context.size() <= room) {
        built = context + request;
    } else if (room >= MIN_USEFUL_CONTEXT_CHARS) {
        compacted = true;
        built = trim_block(context, room - TRIM_MARKER_CHARS) + request;
    } else {
        // No room for context worth sending. Without it, "continue from the previous
        // answer" would point at nothing, so send only what the user wrote.
        compacted = true;
        std::cerr << "[session] " << session_id << ": follow-up of " << followup.size()
                  << " chars leaves no room in a budget of " << max_context_chars
                  << "; prior context dropped" << std::endl;
        built = followup;
    }

    out.prompt = built;
    out.compaction = {
        {"used",              compacted},
        {"max_context_chars", max_context_chars},
        {"original_chars",    original.size()},
        {"built_chars",       built.size()},
        {"target_agent",      target_agent}
    };
    return out;
}

}  // namespace session_ctx
