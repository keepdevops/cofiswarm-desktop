#include "coordinator_context.h"
#include "session_store.h"
#include "swarm_config_store.h"

#include <iostream>

using json = nlohmann::json;

void coordinator_load_history(CoordinatorState& st) {
    if (!st.history_repo.load(st.history)) return;  // logged; corrupt file moved aside
    // Backfill: entries written before _run_id existed have no stable key
    // for edit/update. Stamp one so every historical run becomes editable,
    // and persist once if we changed anything (idempotent on later loads).
    bool backfilled = false;
    for (auto& entry : st.history) {
        if (!entry.is_object()) continue;
        if (!entry.contains("_run_id") || !entry["_run_id"].is_string()
            || entry["_run_id"].get<std::string>().empty()) {
            entry["_run_id"] = session_new_id("run");
            backfilled = true;
        }
    }
    if (backfilled) coordinator_save_history(st);
}

void coordinator_save_history(CoordinatorState& st) {
    st.history_repo.save(st.history);  // atomic; logs its own failure
}

void coordinator_load_sessions(CoordinatorState& st) {
    session_load(st.sessions, st.sessions_repo);
}

void coordinator_save_sessions(CoordinatorState& st) {
    session_save(st.sessions, st.sessions_repo);
}

bool coordinator_persist_modes_locked(CoordinatorState& st) {
    return swarm_mirror_modes_presets(st.swarm_stores(), st.modes_config,
        st.presets_mutex, st.presets);
}
