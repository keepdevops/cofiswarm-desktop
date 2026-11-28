#pragma once
#include "coordinator_routes_includes.h"
#include "coordinator_routes_architect_synthesis.h"
#include <map>
#include <string>
#include <vector>

/** Persist a streaming run to history + sessions and emit the session SSE event.
 *  `shown` (agent -> screen text, where it differs from the agent's work) goes to
 *  the history entry only, so a reopened run shows its refusals and notices.
 *  `final_text` is the synthesizer's merged answer, if one ran: saved as the
 *  run's final, which a reopened run shows and a follow-up reads. */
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
    const nlohmann::json& shown = nlohmann::json::object(),
    const std::string& final_text = "",
    bool stopped = false,  // the client went away mid-run (Stop, reload, closed tab)
    bool save_to_rag = true,  // post the answers to RAG; a stopped run never does
    bool followup = false,  // is_followup_run()
    const std::vector<std::string>& lessons = {},  // run ids given as lessons: history "_meta" only
    const nlohmann::json& route = nullptr);  // a routed graph's selection: history "_meta.route"
