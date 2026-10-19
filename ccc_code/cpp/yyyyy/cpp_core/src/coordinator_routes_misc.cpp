#include "kv_slots.h"
#include "coordinator_run_record.h"
#include "coordinator_routes_includes.h"
#include "coordinator_routes_internal.h"
#include "coordinator_routes_cache.h"
#include "coordinator_kv_ops.h"
#include "host_memory.h"
#include "rss_generator.h"
#include "agent_health.h"
#include "session_store.h"  // session_new_id — stamp _run_id on history entries

void register_coordinator_routes_misc(httplib::Server& svr, CoordinatorState& st) {
    svr.Post("/api/clear-cache", [&st](const httplib::Request&, httplib::Response& res) {
        std::cout << "\n🗑️  [Swarm Matrix] Clearing KV cache on all agents..." << std::endl;

        auto port_results = coordinator_kv_ops::clear_kv_on_ports(
            coordinator_kv_ops::agent_port_slots(st.agents),
            coordinator_kv_ops::agent_port_engines(st.agents));
        json results;
        for (const auto& a : st.agents) results[a.name] = port_results[a.port];

        // RSS History event (no-op unless coordinator.rss.enabled).
        rss_generator::publish(rss_generator::Category::History,
            "KV cache cleared",
            "ports=" + std::to_string(port_results.size())
            + " agents=" + std::to_string(st.agents.size()));

        res.set_content(results.dump(), "application/json");
        std::cout << "✅ [Swarm Matrix] KV cache clear complete" << std::endl;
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
// The commit time, passed in by the build (CMakeLists.txt). Not __DATE__/__TIME__:
// a wall-clock stamp made every rebuild of identical source a different binary.
#ifndef MATRIX_BUILD_DATE
#define MATRIX_BUILD_DATE ""
#endif
        const char* env = std::getenv("MATRIX_VERSION");
        json out;
        out["version"]   = (env && env[0]) ? env : MATRIX_VERSION;
        out["component"] = "coordinator";
        out["built"]     = MATRIX_BUILD_DATE;
        out["httplib"]   = CPPHTTPLIB_VERSION;
        res.set_content(out.dump(), "application/json");
    });

    // GET /api/circuit-breakers — reshape the per-agent breaker snapshot into
    // the { breakers:[...], alerts:[...] } envelope the Workspace "Circuit &
    // Alerts" dashboard expects. Tripped breakers also emit a synthetic alert.
    svr.Get("/api/circuit-breakers", [&st](const httplib::Request&, httplib::Response& res) {
        // Shape of snapshot(): { name: { recent_failures, tripped, cooldown_remaining_ms } }
        json health = agent_health::snapshot();
        std::map<std::string, int> name_to_port;
        for (const auto& a : st.agents) name_to_port[a.name] = a.port;

        const int THRESHOLD = 3; // mirrors agent_health.cpp compile-time constant
        json breakers = json::array();
        json alerts = json::array();
        for (auto& [name, h] : health.items()) {
            int failures = h.value("recent_failures", 0);
            bool tripped = h.value("tripped", false);
            long long cooldown = h.value("cooldown_remaining_ms", 0LL);
            // Open while cooling down; half-open once cooldown elapses but still tripped.
            std::string state = !tripped ? "closed" : (cooldown > 0 ? "open" : "half-open");

            json b;
            b["id"] = name;
            b["name"] = name;
            if (name_to_port.count(name)) b["target"] = "port " + std::to_string(name_to_port[name]);
            b["state"] = state;
            b["failures"] = failures;
            b["threshold"] = THRESHOLD;
            if (cooldown > 0) b["cooldownMs"] = cooldown;
            breakers.push_back(b);

            if (tripped) {
                json al;
                al["id"] = "cb-" + name;
                al["severity"] = (state == "open") ? "critical" : "warning";
                al["source"] = name;
                al["message"] = (state == "open")
                    ? ("Circuit open — " + std::to_string(failures) + " recent failures, cooldown "
                        + std::to_string(cooldown / 1000) + "s")
                    : "Circuit half-open — probing recovery";
                alerts.push_back(al);
            }
        }
        json out;
        out["breakers"] = breakers;
        out["alerts"] = alerts;
        res.set_content(out.dump(), "application/json");
    });

    register_pressure_routes(svr, st.agents);
    kv_slots::register_routes(svr, st.agents);
    register_eviction_routes(svr, st.agents);
    register_coordinator_routes_cache(svr, st);
    apply_startup_response_cache_config(st.startup_config);

    svr.Get("/api/metrics", [&st](const httplib::Request&, httplib::Response& res) {
        json out = agent_metrics::snapshot();
        std::map<std::string, int> name_to_port;
        for (const auto& a : st.agents) name_to_port[a.name] = a.port;
        for (auto& [name, entry] : out.items()) {
            if (name_to_port.count(name)) entry["port"] = name_to_port[name];
        }
        res.set_content(out.dump(), "application/json");
    });

    svr.Post("/api/slots/evict", [&st](const httplib::Request&, httplib::Response& res) {
        json prior = agent_metrics::snapshot();
        agent_metrics::reset();
        json ports_out = coordinator_kv_ops::evict_slots_on_ports(
            coordinator_kv_ops::agent_port_slots(st.agents));
        std::cout << "🧹 [slots/evict] KV cleared, metrics reset" << std::endl;
        res.set_content(json({
            {"status", "ok"},
            {"ports", ports_out},
            {"prior_metrics", prior}
        }).dump(), "application/json");
    });

    svr.Post("/api/history/entry", [&st](const httplib::Request& req, httplib::Response& res) {
        try {
            auto body = json::parse(req.body);
            std::string prompt     = body.value("prompt", "");
            std::string result     = body.value("result", "");
            std::string mode       = body.value("mode", "");
            std::string session_id = body.value("session_id", "");
            if (prompt.empty()) {
                res.status = 400;
                res.set_content("{\"error\":\"prompt required\"}", "application/json");
                return;
            }
            auto now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::system_clock::now().time_since_epoch()).count();
            // Same entry shape as streaming/dispatch runs (coordinator_run_record.h);
            // an orchestrate run has no per-agent outputs and no session record.
            RunRecord r;
            r.prompt       = prompt;
            r.temperature  = body.value("temperature", 0.2);
            r.timestamp_ms = now_ms;
            r.final        = result;
            r.entry_mode   = mode;
            r.session_id   = session_id;
            r.run_id       = session_new_id("run");
            const std::string run_id = r.run_id;
            json entry = run_history_entry(r);
            entry["_orchestrate"] = true;
            {
                std::lock_guard<std::mutex> lock(st.history_mutex);
                st.history.push_back(entry);
                coordinator_save_history(st);
            }
            // Return run_id so the client can address this entry for later edits.
            res.set_content(json{{"ok", true}, {"run_id", run_id}}.dump(), "application/json");
        } catch (const std::exception& e) {
            std::cerr << "[history/entry] " << e.what() << "\n";
            res.status = 500;
            res.set_content(json{{"error", e.what()}}.dump(), "application/json");
        }
    });

    svr.Options(R"(/api/.*)", [](const httplib::Request&, httplib::Response& res) {
        res.set_header("Access-Control-Allow-Methods", "POST, GET, PUT, OPTIONS");
        res.set_header("Access-Control-Allow-Headers", "Content-Type");
        res.status = 204;
    });
}
