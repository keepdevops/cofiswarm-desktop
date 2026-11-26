#pragma once
// One way to record a finished run, for both the streaming path
// (persist_stream_run) and the non-streaming dispatch path
// (dispatch_write_history). They were two hand-written copies of the same
// steps; the streaming copy stored its whole history entry as the session
// run's "agents", leaking bookkeeping into follow-up context (see
// run_entry_keys.h).
//
// run_history_entry / run_session_record are pure (unit-tested); record_run
// takes the locks and saves. Both records are cleaned to valid UTF-8, so an answer
// cut mid-character cannot make the saves after it throw.

#include "code_fence_normalize.h"
#include "coordinator_context.h"
#include "coordinator_history_save.h"
#include "json_utf8.h"
#include "run_entry_keys.h"
#include "session_store.h"

#include <iostream>
#include <string>
#include <utility>
#include <vector>

struct RunRecord {
    nlohmann::json agents = nlohmann::json::object();  // agent name -> output
    std::string prompt;
    double temperature = 0.0;
    long long timestamp_ms = 0;
    std::string session_id, run_id, parent_run_id;
    std::string session_mode;                       // "mode" in the session run
    nlohmann::json entry_mode = nullptr;            // history "_mode"; null = omit
    nlohmann::json final = nullptr;                 // history "_final"; null = omit
    nlohmann::json meta = nullptr;                  // history "_meta"; null = omit
    // history "_shown": agent -> what the screen showed, where that is not its work
    // (refusals, time-budget notices). History only; never session context.
    nlohmann::json shown = nullptr;
    bool stopped = false;  // the user stopped it: history "_stopped", never session context
    // A follow-up of a session with a run, its context dropped for lack of room or not, or a
    // quality pass (is_followup_run): history "_followup" only, true or false.
    bool followup = false;
    bool save_to_rag = true;  // false: the user turned "Save answers" off for this run
    nlohmann::json session_extra = nlohmann::json::object();  // merged into the session run
    // The run ids of the lessons the agents were given: history "_meta.lessons" only,
    // never the lesson text and never the session run.
    std::vector<std::string> lessons;
};

/** The lesson ids a run's rag meta says were rendered ("rag": {"lessons": [...]}). */
inline std::vector<std::string> lessons_in_meta(const nlohmann::json& meta) {
    std::vector<std::string> out;
    if (!meta.is_object() || !meta.contains("rag") || !meta["rag"].is_object()) return out;
    const auto& rag = meta["rag"];
    if (!rag.contains("lessons") || !rag["lessons"].is_array()) return out;
    for (const auto& id : rag["lessons"])
        if (id.is_string()) out.push_back(id.get<std::string>());
    return out;
}

/** Answers the user opted out of saving, or of a run they stopped: never in RAG. */
inline bool run_kept_out_of_rag(const RunRecord& r) { return !r.save_to_rag || r.stopped; }

/** The /api/history entry: agent outputs plus bookkeeping, code fences normalised. */
inline nlohmann::json run_history_entry(const RunRecord& r) {
    nlohmann::json entry = r.agents.is_object() ? r.agents : nlohmann::json::object();
    entry["prompt"]      = r.prompt;
    entry["temperature"] = r.temperature;
    entry["timestamp"]   = r.timestamp_ms;
    if (!r.final.is_null())      entry["_final"] = r.final;
    if (!r.entry_mode.is_null()) entry["_mode"]  = r.entry_mode;
    if (!r.meta.is_null())       entry["_meta"]  = r.meta;
    if (!r.lessons.empty()) {  // streamed runs have no _meta: it holds the lessons alone
        if (!entry.contains("_meta") || !entry["_meta"].is_object()) entry["_meta"] = nlohmann::json::object();
        entry["_meta"]["lessons"] = r.lessons;
    }
    if (r.shown.is_object() && !r.shown.empty()) entry["_shown"] = r.shown;
    if (r.stopped)               entry["_stopped"] = true;
    // Always written: an entry without it was made before lessons existed (they refuse it).
    entry["_followup"] = r.followup;
    if (run_kept_out_of_rag(r))  entry["_save_to_rag"] = false;  // absent = saved
    entry["_session_id"] = r.session_id;
    entry["_run_id"]     = r.run_id;
    code_fence::normalize_agents_in_entry(entry);
    return json_utf8::cleaned(std::move(entry));
}

/** The session run: agent outputs ONLY under "agents" — never the history entry. */
inline nlohmann::json run_session_record(const RunRecord& r) {
    nlohmann::json agents = r.agents.is_object() ? r.agents : nlohmann::json::object();
    code_fence::normalize_agents_in_entry(agents);
    nlohmann::json run = {
        {"run_id",        r.run_id},
        {"parent_run_id", r.parent_run_id},
        {"prompt",        r.prompt},
        {"mode",          r.session_mode},
        {"agents",        agents},
        {"timestamp",     r.timestamp_ms},
    };
    for (auto it = r.session_extra.begin(); it != r.session_extra.end(); ++it)
        run[it.key()] = it.value();
    if (run_kept_out_of_rag(r)) run["save_to_rag"] = false;  // the backfill skips it; absent = saved
    return json_utf8::cleaned(std::move(run));
}

/**
 * Append to history and to the session, saving both. The run has already happened,
 * so a failed save is logged, never thrown, and the run stays in memory.
 */
inline void record_run(CoordinatorState& st, const RunRecord& r) {
    {
        std::lock_guard<std::mutex> lock(st.history_mutex);
        st.history.push_back(run_history_entry(r));
        if (!history_save::try_save(st, "record_run"))
            std::cerr << "❌ [record_run] run " << json_utf8::clean_text(r.run_id)
                      << " is not on disk; kept in memory" << std::endl;
    }
    {
        std::lock_guard<std::mutex> lock(st.sessions_mutex);
        session_append_run(st.sessions, json_utf8::clean_text(r.session_id), run_session_record(r));
        try {
            coordinator_save_sessions(st);  // the repo logs a failed write
        } catch (const std::exception& e) {
            std::cerr << "❌ [record_run] saving sessions failed: " << e.what() << std::endl;
        }
    }
}
