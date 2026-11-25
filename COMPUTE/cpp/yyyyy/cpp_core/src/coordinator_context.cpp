#include "coordinator_context.h"
#include "session_store.h"
#include "swarm_config_store.h"

#include <iostream>

using json = nlohmann::json;

void coordinator_load_history(CoordinatorState& st) {
    // Backfill under the repo lock: stamp a _run_id and save as one
    // read-modify-write, so another writer cannot replace the file between them.
    // A failed save keeps the loaded runs in memory; only a failed load clears it.
    std::vector<json> loaded;
    bool saw_file = false;
    st.history_repo.update([&](std::vector<json>& runs) {
        saw_file = true;
        bool backfilled = false;
        for (auto& entry : runs) {
            if (!entry.is_object()) continue;
            if (!entry.contains("_run_id") || !entry["_run_id"].is_string()
                || entry["_run_id"].get<std::string>().empty()) {
                entry["_run_id"] = session_new_id("run");
                backfilled = true;
            }
        }
        loaded = runs;
        return backfilled;
    });
    if (saw_file) st.history = std::move(loaded);
    else st.history.clear();
}

bool coordinator_save_history(CoordinatorState& st) {
    return st.history_repo.save(st.history);  // atomic; logs its own failure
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
