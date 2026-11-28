#include "coordinator_routes_architect_persist.h"
#include "coordinator_run_record.h"
#include "rag_agent_ingest.h"
#include <chrono>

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
    const nlohmann::json& shown,
    const std::string& final_text,
    bool stopped,
    bool save_to_rag,
    bool followup,
    const std::vector<std::string>& lessons,
    const nlohmann::json& route)
{
    RunRecord r;
    r.stopped = stopped;
    r.save_to_rag = save_to_rag;
    r.followup = followup;
    r.lessons = lessons;
    if (route.is_object() && !route.empty()) r.meta = {{"route", route}};
    for (const auto& [name, text] : outputs) r.agents[name] = text;
    r.shown = shown;
    if (!final_text.empty()) {
        r.final = final_text;                       // history "_final"
        r.session_extra["final"] = final_text;      // "Previous final answer" in a follow-up
    }
    r.prompt        = user_prompt;
    r.temperature   = temperature;
    r.timestamp_ms  = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    r.session_id    = session_id;
    r.run_id        = run_id;
    r.parent_run_id = parent_run_id;
    r.session_mode  = mode;
    r.entry_mode    = mode;
    record_run(st, r);
    if (!run_kept_out_of_rag(r))
        rag_ingest::post_async(rag_ingest::payloads(session_id, outputs));
    write_event("session", json({
        {"session_id", session_id},
        {"run_id",     run_id}
    }).dump());
}
