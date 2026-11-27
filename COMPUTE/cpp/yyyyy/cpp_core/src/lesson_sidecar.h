#pragma once
// The RAG sidecar's lesson writes (COMPUTE/orchestration/rag/lessons_service.py), on
// loopback at RAG_INGEST_PORT, each within kTimeoutMs:
//   POST   /lessons        {run_id, session_id, mode, prompt, lesson}
//   DELETE /lessons/<run>  -> {deleted}
//   GET    /lessons?limit=&offset=  -> {lessons, total, limit, offset}  (the UI's list)
//   PUT    /lessons/votes  {voter_run_id, lesson_run_ids, verdict}  (D7: idempotent)
// Never throws. A failure is a Reply with ok() false and `error` saying why; the
// caller logs it, once, with its own context. Call the writes (add, remove, votes) only
// from the lesson worker (lesson_worker.h), with no lock held. list() is a read: the
// route handler calls it directly, also with no lock held.

#include "json.hpp"

#include <string>
#include <vector>

namespace lesson_sidecar {

constexpr int kTimeoutMs = 5000;
constexpr size_t kMaxVoteIds = 50;  // lessons_request.MAX_VOTES

struct Reply {
    int status = 0;     // HTTP status; 0 when there was no answer
    std::string error;  // empty when ok()
    std::string body;   // the sidecar's answer, as sent
    bool timed_out = false;  // no answer in time (status 0): the call may still have landed
    bool ok() const { return status == 200 && error.empty(); }
};

Reply add(const nlohmann::json& lesson);
Reply remove(const std::string& run_id);
/** `query` is the already-validated "limit=..&offset=.." (or empty). */
Reply list(const std::string& query);
/** In chunks of kMaxVoteIds; the first failure is returned. */
Reply votes(const std::string& voter_run_id, const std::vector<std::string>& lesson_run_ids,
            const nlohmann::json& verdict);

}  // namespace lesson_sidecar
