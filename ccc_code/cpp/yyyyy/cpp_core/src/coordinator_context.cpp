#include "coordinator_context.h"
#include "session_store.h"
#include "swarm_config_store.h"

#include <fstream>
#include <iostream>

using json = nlohmann::json;

void coordinator_load_history(CoordinatorState& st) {
    std::ifstream f(st.history_path);
    if (!f.is_open()) return;
    try {
        json arr = json::parse(f);
        if (arr.is_array()) st.history = arr.get<std::vector<json>>();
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
    } catch (const std::exception& e) {
        std::cerr << "❌ Failed to parse history: " << e.what() << std::endl;
    }
}

void coordinator_save_history(CoordinatorState& st) {
    std::ofstream f(st.history_path);
    if (!f.is_open()) {
        std::cerr << "❌ Failed to open history file for writing: " << st.history_path << std::endl;
        return;
    }
    f << json(st.history).dump(2);
}

void coordinator_load_sessions(CoordinatorState& st) {
    session_load(st.sessions, st.sessions_path);
}

void coordinator_save_sessions(CoordinatorState& st) {
    session_save(st.sessions, st.sessions_path);
}

bool coordinator_persist_modes_locked(CoordinatorState& st) {
    return swarm_mirror_modes_presets(st.swarm_paths(), st.modes_config,
        st.presets_mutex, st.presets);
}
