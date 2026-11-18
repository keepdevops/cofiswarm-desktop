#pragma once
// PUT /api/history/:run_id  body: { result }
// Overwrites the synthesized reply (_final) of a persisted history entry so
// in-editor edits from the coordinator UI survive reload and session-switch.
// The entry is addressed by its stable _run_id (stamped on append, backfilled
// on load). Returns { ok, run_id } or 404 if the run_id is unknown.

#include "coordinator_context.h"
#include "http_body.h"
#include "httplib.h"
#include "json.hpp"
#include <mutex>
#include <string>

inline void register_coordinator_routes_history_update(httplib::Server& svr,
                                                        CoordinatorState& st) {
    svr.Put(R"(/api/history/([^/]+))",
            [&st](const httplib::Request& req, httplib::Response& res) {
        const std::string run_id = req.matches[1];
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

            bool found = false;
            {
                std::lock_guard<std::mutex> lock(st.history_mutex);
                for (auto& entry : st.history) {
                    if (entry.is_object() && entry.value("_run_id", "") == run_id) {
                        entry["_final"] = result;
                        found = true;
                        break;
                    }
                }
                if (found) coordinator_save_history(st);
            }
            if (!found) {
                res.status = 404;
                res.set_content("{\"error\":\"unknown run_id\"}", "application/json");
                return;
            }
            std::cout << "✎ [history/update] " << run_id << std::endl;
            res.set_content(nlohmann::json({{"ok", true}, {"run_id", run_id}}).dump(),
                            "application/json");
        } catch (const std::exception& e) {
            std::cerr << "[history/update] " << e.what() << "\n";
            res.status = 500;
            res.set_content(nlohmann::json({{"error", e.what()}}).dump(),
                            "application/json");
        }
    });
}
