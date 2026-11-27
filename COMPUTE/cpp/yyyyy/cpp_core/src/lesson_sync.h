#pragma once
// What a saved vote or edit means for the sidecar's lessons, sent off the request on
// the lesson worker (lesson_worker.h), whether or not Lessons is on:
//   after_vote  a clear or a downvote deletes the run's own lesson (D5, D9), and the
//               run's stored verdict is sent as its credit for every lesson it used
//               (_meta.lessons; D7: idempotent, null removes it)
//   after_edit  an edit of the run's answer deletes its lesson (D9); the vote stays
//   repair      at start, the credit of every run that used lessons and has a verdict
//               is sent again, so one lost to a crash or a down sidecar is repaired;
//               retried with a bounded back-off while the sidecar is not up (lesson_repair.h)
// Each job logs at most one error line; the vote or edit is already saved.

#include "json.hpp"

#include <string>
#include <vector>

struct CoordinatorState;

namespace lesson_sync {

/** The run ids in an entry's _meta.lessons; empty when none. */
std::vector<std::string> used_lessons(const nlohmann::json& entry);

void after_vote(CoordinatorState& st, const std::string& run_id, const nlohmann::json& verdict);
void after_edit(CoordinatorState& st, const std::string& run_id);
/** Starts the repair on its own thread; returns how many runs it covers. Never blocks. */
size_t repair(CoordinatorState& st);

}  // namespace lesson_sync
