#pragma once
// PUT /api/history/:run_id/outcome
//   body: { verdict: "up"|"down"|null, source: "user"|"test", note?: string }
// Records a thumbs up or down on a run; null clears it. Answers
//   200 { ok, run_id, outcome, previous }  (verdicts, or null)
//   400 naming the field, 404 for an unknown run_id, 500 if it was not saved.
//   409 when a test verdict would replace or clear the user's (D10).
// `previous` is exactly the verdict this vote replaced: reading it, writing the
// new one and saving are one critical section, undone if the save fails.
// Once saved, the run's lesson and the credit of the lessons it used are updated
// off the request (lesson_sync.h): a slow or down sidecar never delays the answer.

#include "coordinator_history_save.h"
#include "http_body.h"
#include "httplib.h"
#include "json.hpp"
#include "lesson_sync.h"
#include "run_outcome.h"

#include <chrono>
#include <iostream>
#include <string>

namespace outcome_route {

// `body` has passed run_outcome::check.
inline history_save::Result record(CoordinatorState& st, const std::string& run_id,
                                   const nlohmann::json& body, nlohmann::json& previous) {
    return history_save::change_entry(st, run_id, "history/outcome", [&](nlohmann::json& entry) {
        if (run_outcome::overrides_user(entry, body)) return false;  // D10
        // Taken under the lock, so `at` follows the order votes were applied in.
        const long long now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
        previous = run_outcome::apply(entry, body, now_ms);
        return true;
    });
}

}  // namespace outcome_route

inline void register_coordinator_routes_outcome(httplib::Server& svr, CoordinatorState& st) {
    svr.Put(R"(/api/history/([^/]+)/outcome)",
            [&st](const httplib::Request& req, httplib::Response& res) {
        const std::string run_id = req.matches[1];
        // The path is decoded, so an id may hold newlines or invalid UTF-8: quoted for the log.
        const std::string shown = nlohmann::json(run_id).dump(
            -1, ' ', true, nlohmann::json::error_handler_t::replace);
        auto fail = [&res](int status, const std::string& why) {
            res.status = status;
            res.set_content(nlohmann::json{{"error", why}}.dump(), "application/json");
        };
        try {
            nlohmann::json body, previous;
            if (!http_body::parse_object(req, res, body, "history outcome PUT")) return;
            if (const std::string why = run_outcome::check(body); !why.empty()) {
                std::cerr << "❌ [history/outcome] refused: " << why << std::endl;
                return fail(400, why);
            }
            switch (outcome_route::record(st, run_id, body, previous)) {
            case history_save::Result::UnknownRun:
                std::cout << "[history/outcome] unknown run_id " << shown << std::endl;
                return fail(404, "unknown run_id");
            case history_save::Result::SaveFailed:
                std::cerr << "❌ [history/outcome] " << shown << " not saved; vote undone" << std::endl;
                return fail(500, "outcome not saved: history could not be written");
            case history_save::Result::Refused:
                std::cout << "[history/outcome] " << shown << " refused: a test verdict never replaces the user's"
                          << std::endl;
                return fail(409, "a test verdict never replaces or clears the user's");
            case history_save::Result::Saved:
                break;
            }
            lesson_sync::after_vote(st, run_id, body["verdict"]);
            std::cout << "[history/outcome] " << shown << " " << previous.dump() << " -> "
                      << body["verdict"].dump() << std::endl;
            res.set_content(nlohmann::json{{"ok", true}, {"run_id", run_id},
                                           {"outcome", body["verdict"]},
                                           {"previous", previous}}.dump(), "application/json");
        } catch (const std::exception& e) {
            std::cerr << "❌ [history/outcome] " << e.what() << std::endl;
            fail(500, "outcome failed; see the coordinator log");
        }
    });
}
