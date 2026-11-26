#pragma once
// POST /api/lessons/:run_id  (no body)
// Writes a lesson from a run the user upvoted, for the UI to call after the vote
// when Lessons is on; the vote route never writes one. Answers
//   200 {lesson, agent}   lesson null when the writer found nothing reusable (NONE)
//   404 unknown run_id;   409 with the reason (lesson_eligible.h), while another write
//   for the run is running, or when the run changed while it was written;
//   503 when no live agent can write it;  502 when the writer or the sidecar failed.
//
// Order: the run is checked under history_mutex, which is released; the writer agent
// is called; then, on the lesson worker, the run is checked again and the lesson
// written; then checked once more. A run that is no longer an eligible upvote, or
// whose text or vote changed, keeps no lesson and answers 409.

#include "httplib.h"

struct CoordinatorState;

void register_coordinator_routes_lessons(httplib::Server& svr, CoordinatorState& st);
