#include "kv_slots.h"
#include "coordinator_history_save.h"
#include "coordinator_run_record.h"
#include "coordinator_routes_includes.h"
#include "coordinator_routes_internal.h"
#include "coordinator_routes_cache.h"
#include "coordinator_kv_ops.h"
#include "host_memory.h"
#include "agent_health.h"
#include "session_store.h"  // session_new_id — stamp _run_id on history entries
#include "session_clear.h"

void register_coordinator_routes_misc(httplib::Server& svr, CoordinatorState& st) {
    svr.Post("/api/session/clear", [](const httplib::Request& req, httplib::Response& res) {
        session_clear::answer(req, res, "session/clear");
    });

    svr.Post("/api/clear-cache", [&st](const httplib::Request&, httplib::Response& res) {
        std::cout << "\n🗑️  [Cofiswarm] Clearing KV cache on all agents..." << std::endl;

        auto port_results = coordinator_kv_ops::clear_kv_on_ports(
            coordinator_kv_ops::agent_port_slots(st.agents),
            coordinator_kv_ops::agent_port_engines(st.agents));
        json results;
        for (const auto& a : st.agents) results[a.name] = port_results[a.port];

        res.set_content(results.dump(), "application/json");
        std::cout << "✅ [Cofiswarm] KV cache clear complete" << std::endl;
    });

    svr.Get("/api/memory", [](const httplib::Request&, httplib::Response& res) {
        res.set_content(host_memory_snapshot().dump(), "application/json");
    });

    // Build/version identity. MATRIX_VERSION is injected at compile time from
    // package.json (see build_cpp_binaries.sh); a runtime MATRIX_VERSION env
    // var overrides it for local testing. Falls back to "dev" for ad-hoc builds.
    svr.Get("/api/version", [](const httplib::Request&, httplib::Response& res) {
#ifndef MATRIX_VERSION
#define MATRIX_VERSION "dev"
#endif
        const char* env = std::getenv("MATRIX_VERSION");
        json out;
        out["version"]   = (env && env[0]) ? env : MATRIX_VERSION;
        out["component"] = "coordinator";
        out["built"]     = std::string(__DATE__) + " " + __TIME__;
        out["httplib"]   = CPPHTTPLIB_VERSION;
        res.set_content(out.dump(), "application/json");
    });

    register_pressure_routes(svr, st.agents);
    kv_slots::register_routes(svr, st.agents);
    apply_startup_response_cache_config(st.startup_config);

    svr.Post("/api/history/entry", [&st](const httplib::Request& req, httplib::Response& res) {
        // A client mistake is a 400 naming the field; it used to be a 500 carrying
        // the JSON library's exception text.
        auto refuse = [&res](const std::string& why) {
            std::cerr << "❌ [history/entry] refused: " << why << "\n";
            res.status = 400;
            res.set_content(json{{"error", why}}.dump(), "application/json");
        };
        const json body = json::parse(req.body, nullptr, /*allow_exceptions=*/false);
        if (body.is_discarded() || !body.is_object()) return refuse("request body must be a JSON object");
        for (const char* k : {"prompt", "result", "mode", "session_id"})
            if (body.contains(k) && !body[k].is_null() && !body[k].is_string())
                return refuse(std::string("'") + k + "' must be a string");
        if (body.contains("temperature") && !body["temperature"].is_null() && !body["temperature"].is_number())
            return refuse("'temperature' must be a number");
        if (body.contains("save_to_rag") && !body["save_to_rag"].is_null() && !body["save_to_rag"].is_boolean())
            return refuse("'save_to_rag' must be a boolean");
        // The run ids of the lessons a Python-mode run was given (history "_meta.lessons").
        std::vector<std::string> lessons;
        if (body.contains("lessons") && !body["lessons"].is_null()) {
            if (!body["lessons"].is_array()) return refuse("'lessons' must be a list of run ids");
            for (const auto& id : body["lessons"]) {
                if (!id.is_string() || id.get<std::string>().empty())
                    return refuse("'lessons' must be a list of non-empty run ids");
                lessons.push_back(id.get<std::string>());
            }
        }
        auto str = [&body](const char* k) {
            return body.contains(k) && body[k].is_string() ? body[k].get<std::string>() : std::string();
        };
        const std::string prompt = str("prompt");
        if (prompt.find_first_not_of(" \t\r\n") == std::string::npos)
            return refuse("'prompt' must be a non-empty string");
        try {
            const std::string result = str("result"), mode = str("mode");
            auto now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::system_clock::now().time_since_epoch()).count();
            // Same entry shape as streaming/dispatch runs (coordinator_run_record.h);
            // an orchestrate run has no per-agent outputs and no session record.
            RunRecord r;
            r.prompt       = prompt;
            r.temperature  = body.contains("temperature") && body["temperature"].is_number()
                                 ? body["temperature"].get<double>() : 0.2;
            r.timestamp_ms = now_ms;
            r.final        = result;
            r.entry_mode   = mode;
            // Without one it could not be reopened from Prompt History.
            r.session_id   = str("session_id");
            if (r.session_id.empty()) r.session_id = session_new_id("sess");
            r.save_to_rag  = !(body.contains("save_to_rag") && body["save_to_rag"] == false);
            r.run_id       = session_new_id("run");
            r.lessons      = std::move(lessons);  // empty: no "_meta.lessons"
            const std::string run_id = r.run_id;
            json entry = run_history_entry(r);
            entry["_orchestrate"] = true;
            if (!history_save::append(st, std::move(entry), "history/entry")) {
                std::cerr << "❌ [history/entry] " << run_id << " not saved; entry removed" << std::endl;
                res.status = 500;
                res.set_content(json{{"error", "run not saved: history could not be written"}}.dump(),
                                "application/json");
                return;
            }
            // run_id addresses this entry for later edits and votes.
            res.set_content(json{{"ok", true}, {"run_id", run_id}, {"session_id", r.session_id}}.dump(), "application/json");
        } catch (const std::exception& e) {
            std::cerr << "❌ [history/entry] " << e.what() << std::endl;
            res.status = 500;
            res.set_content(json{{"error", "history entry failed; see the coordinator log"}}.dump(),
                            "application/json");
        }
    });

    svr.Options(R"(/api/.*)", [](const httplib::Request&, httplib::Response& res) {
        res.set_header("Access-Control-Allow-Methods", "POST, GET, PUT, OPTIONS");
        res.set_header("Access-Control-Allow-Headers", "Content-Type");
        res.status = 204;
    });
}
