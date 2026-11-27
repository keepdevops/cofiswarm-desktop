#pragma once
#include "coordinator_routes_dispatch_prepare.h"
#include "coordinator_routes_internal.h"
#include "coordinator_run_record.h"
#include <string>

inline void dispatch_write_history(
        CoordinatorState& st,
        const json& envelope,
        const std::string& user_prompt,
        double temperature,
        long long timestamp_ms,
        const std::string& session_id,
        const std::string& run_id,
        const std::string& parent_run_id,
        const std::string& effective_prompt,
        bool followup,
        bool quality_pass,
        const std::string& mode_name,
        const json& compaction,
        bool save_to_rag,
        bool followup_run) {  // is_followup_run(); `followup` is what the request asked for
    RunRecord r;
    r.agents        = envelope.value("agents", json::object());
    r.prompt        = user_prompt;
    r.temperature   = temperature;
    r.timestamp_ms  = timestamp_ms;
    r.session_id    = session_id;
    r.run_id        = run_id;
    r.parent_run_id = parent_run_id;
    r.session_mode  = mode_name;
    r.save_to_rag   = save_to_rag;
    r.followup      = followup_run;
    if (envelope.contains("mode")) r.entry_mode = envelope["mode"];
    if (!envelope.value("final", json()).is_null()) r.final = envelope["final"];
    if (envelope.contains("meta")) r.meta = envelope["meta"];
    r.lessons = lessons_in_meta(r.meta);  // "_meta.lessons": the ids only, as rendered
    r.session_extra = {
        {"effective_prompt", effective_prompt},
        {"followup",         followup},
        {"quality_pass",     quality_pass},
        {"final",            envelope.value("final", json(nullptr))},
    };
    if (followup) r.session_extra["compaction"] = compaction;
    record_run(st, r);
}
