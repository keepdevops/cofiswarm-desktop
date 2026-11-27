#pragma once
// The lessons list, fronting the RAG sidecar so the UI talks to one origin (D11):
//   GET    /api/lessons?limit=&offset=   the sidecar's page, as it sends it:
//                                        {lessons, total, limit, offset}
//   DELETE /api/lessons/:run_id          {deleted}  (a boolean; false when there was none)
// limit must be an integer >= 1 and offset >= 0 (400, before any sidecar call); the
// sidecar enforces the upper bound. A sidecar that is down or fails answers 502 {error}; no answer in time, 504.
//
// DELETE bumps the run's epoch first, so a lesson write already in flight for it is
// discarded exactly as a clear discards it, then deletes on the lesson worker (after
// any write queued before it). No lock is held across a sidecar call. The upvote and
// the history entry are not touched.

#include "httplib.h"

struct CoordinatorState;

void register_coordinator_routes_lessons_list(httplib::Server& svr, CoordinatorState& st);
