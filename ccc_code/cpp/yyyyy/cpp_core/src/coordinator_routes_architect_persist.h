#pragma once
#include "coordinator_routes_includes.h"
#include "coordinator_routes_architect_synthesis.h"
#include <map>
#include <string>

/** Persist a streaming run to history + sessions and emit the session SSE event.
 *  `shown` (agent -> screen text, where it differs from the agent's work) goes to
 *  the history entry only, so a reopened run shows its refusals and notices. */
void persist_stream_run(
    const std::string& user_prompt,
    double temperature,
    const std::string& mode,
    const std::string& session_id,
    const std::string& run_id,
    const std::string& parent_run_id,
    const std::map<std::string, std::string>& outputs,
    CoordinatorState& st,
    const WriteEventFn& write_event,
    const nlohmann::json& shown = nlohmann::json::object());
