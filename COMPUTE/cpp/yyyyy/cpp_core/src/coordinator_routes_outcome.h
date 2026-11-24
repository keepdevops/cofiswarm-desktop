#pragma once
// PUT /api/history/:run_id/outcome
//   body: { verdict: "up"|"down"|null, source: "user"|"test", note?: string }
// Records a thumbs up or down on a run; null clears it. Answers
//   200 { ok, run_id, outcome, previous }  (verdicts, or null)
//   400 naming the field, 404 for an unknown run_id, 500 if it was not saved.
// `previous` is exactly the verdict this vote replaced: reading it, writing the
// new one and saving are one critical section, undone if the save fails.

#include "coordinator_context.h"
#include "http_body.h"
#include "httplib.h"
#include "json.hpp"
#include "run_outcome.h"

#include <chrono>
#include <iostream>
#include <mutex>
#include <string>

namespace outcome_route {

enum class Result { Saved, UnknownRun, SaveFailed };

inline bool try_save(CoordinatorState& st) {
    try {
        return coordinator_save_history(st);
    } catch (const std::exception& e) {
        std::cerr << "❌ [history/outcome] saving history failed: " << e.what() << std::endl;
        return false;
    }
}

// `body` has passed run_outcome::check.
inline Result record(CoordinatorState& st, const std::string& run_id,
                     const nlohmann::json& body, nlohmann::json& previous) {
    std::lock_guard<std::mutex> lock(st.history_mutex);
    for (auto& entry : st.history) {
        if (!entry.is_object()) continue;
        const auto id = entry.find("_run_id");
        if (id == entry.end() || *id != run_id) continue;
        // Taken under the lock, so `at` follows the order votes were applied in.
        const long long now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
        const nlohmann::json before = entry;
        previous = run_outcome::apply(entry, body, now_ms);
        if (try_save(st)) return Result::Saved;
        entry = before;
        return Result::SaveFailed;
    }
    return Result::UnknownRun;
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
            case outcome_route::Result::UnknownRun:
                std::cout << "[history/outcome] unknown run_id " << shown << std::endl;
                return fail(404, "unknown run_id");
            case outcome_route::Result::SaveFailed:
                std::cerr << "❌ [history/outcome] " << shown << " not saved; vote undone" << std::endl;
                return fail(500, "outcome not saved: history could not be written");
            case outcome_route::Result::Saved:
                break;
            }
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
