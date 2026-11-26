#pragma once
// Changes to the run log that must be on disk before they are answered: the change
// and its save are one critical section, undone when the change throws or the save fails or throws.
// A change that returns bool may refuse (false): nothing is changed or saved.

#include "coordinator_context.h"

#include <iostream>
#include <mutex>
#include <string>
#include <type_traits>
#include <utility>

namespace history_save {

enum class Result { Saved, UnknownRun, SaveFailed, Refused };

/** Save, logging a throw under `where`. The caller holds st.history_mutex. */
inline bool try_save(CoordinatorState& st, const char* where) {
    try {
        return coordinator_save_history(st);  // a false is logged by the repo
    } catch (const std::exception& e) {
        std::cerr << "❌ [" << where << "] saving history failed: " << e.what() << std::endl;
        return false;
    }
}

/** Apply `change` to the entry with this `_run_id` and save. */
template <class Change>
Result change_entry(CoordinatorState& st, const std::string& run_id, const char* where, Change change) {
    std::lock_guard<std::mutex> lock(st.history_mutex);
    for (auto& entry : st.history) {
        if (!entry.is_object()) continue;
        const auto id = entry.find("_run_id");
        if (id == entry.end() || *id != run_id) continue;
        json before = entry;
        try {
            if constexpr (std::is_same_v<decltype(change(entry)), bool>) {
                if (!change(entry)) {
                    entry = std::move(before);
                    return Result::Refused;
                }
            } else {
                change(entry);
            }
        } catch (...) {
            entry = std::move(before);
            std::cerr << "❌ [" << where << "] changing the entry threw; undone" << std::endl;
            throw;  // the route logs what and answers
        }
        if (try_save(st, where)) return Result::Saved;
        entry = std::move(before);
        return Result::SaveFailed;
    }
    return Result::UnknownRun;
}

/** Add an entry and save; false when it was not saved, and so not added. */
inline bool append(CoordinatorState& st, json entry, const char* where) {
    std::lock_guard<std::mutex> lock(st.history_mutex);
    st.history.push_back(std::move(entry));
    if (try_save(st, where)) return true;
    st.history.pop_back();
    return false;
}

}  // namespace history_save
