#pragma once
// PUT /api/history/:run_id  body: { result }
// Overwrites the synthesized reply (_final) of a persisted history entry so
// in-editor edits from the coordinator UI survive reload and session-switch.
// The entry is addressed by its stable _run_id (stamped on append, backfilled
// on load). Answers { ok, run_id }, 404 for an unknown run_id, or 500 when history
// could not be written; the edit is then undone. A saved edit deletes the run's
// lesson off the request (lesson_sync.h, D9); its vote stays.

#include "coordinator_history_save.h"
#include "http_body.h"
#include "httplib.h"
#include "json.hpp"
#include "lesson_sync.h"
#include <iostream>
#include <string>

inline void register_coordinator_routes_history_update(httplib::Server& svr,
                                                        CoordinatorState& st) {
    svr.Put(R"(/api/history/([^/]+))",
            [&st](const httplib::Request& req, httplib::Response& res) {
        const std::string run_id = req.matches[1];
        auto fail = [&res](int status, const char* why) {
            res.status = status;
            res.set_content(nlohmann::json{{"error", why}}.dump(), "application/json");
        };
        try {
            nlohmann::json body;
            if (!http_body::parse_object(req, res, body, "history PUT")) return;
            // `result` is the edited reply text. Allow empty (clearing a block),
            // but the key must be present so we never blank _final by accident.
            if (!body.contains("result") || !body["result"].is_string()) {
                res.status = 400;
                res.set_content("{\"error\":\"result (string) required\"}",
                                "application/json");
                return;
            }
            const std::string result = body["result"].get<std::string>();

            const auto saved = history_save::change_entry(st, run_id, "history/update",
                [&](nlohmann::json& entry) { entry["_final"] = result; });
            if (saved == history_save::Result::UnknownRun) return fail(404, "unknown run_id");
            if (saved == history_save::Result::SaveFailed) {
                std::cerr << "❌ [history/update] " << run_id << " not saved; edit undone" << std::endl;
                return fail(500, "edit not saved: history could not be written");
            }
            std::cout << "✎ [history/update] " << run_id << std::endl;
            lesson_sync::after_edit(st, run_id);
            res.set_content(nlohmann::json({{"ok", true}, {"run_id", run_id}}).dump(),
                            "application/json");
        } catch (const std::exception& e) {
            std::cerr << "❌ [history/update] " << e.what() << std::endl;
            fail(500, "edit failed; see the coordinator log");
        }
    });
}
