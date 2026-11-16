#include "coordinator_graph_sanitize.h"
#include "coordinator_routes_includes.h"
#include "coordinator_routes_internal.h"
#include "coordinator_custom_modes.h"

// Named execution-graph presets — the UI-restore + "Save As" substrate for the
// Coordinator wizard. Unlike /api/modes/<name>/agents (gated to the 4 registered
// modes), these are keyed by an arbitrary name (a pattern id for per-pattern
// auto-restore, or a user-chosen name for "Save As"), so all 8 wizard patterns
// round-trip. Backed by a reserved key inside modes_config, which is already
// mirrored to disk by coordinator_persist_modes_locked — no new persistence
// plumbing, and never surfaced as a mode (the modes list comes from the registry
// and every mode read is by explicit name, never by iterating modes_config).

namespace {

constexpr const char* GRAPHS_KEY = "_graph_presets";

}  // namespace

void register_coordinator_routes_graphs(httplib::Server& svr, CoordinatorState& st) {
    // GET /api/graphs — list saved presets (name + summary counts).
    svr.Get("/api/graphs", [&st](const httplib::Request&, httplib::Response& res) {
        json out = json::array();
        std::lock_guard<std::mutex> lock(st.modes_config_mutex);
        if (st.modes_config.contains(GRAPHS_KEY) && st.modes_config[GRAPHS_KEY].is_object()) {
            for (auto it = st.modes_config[GRAPHS_KEY].begin();
                 it != st.modes_config[GRAPHS_KEY].end(); ++it) {
                const json& g = it.value();
                json item = {{"name", it.key()}};
                if (g.is_object()) {
                    if (g.contains("base_mode")) item["base_mode"] = g["base_mode"];
                    item["node_count"] = (g.contains("nodes") && g["nodes"].is_array())
                        ? g["nodes"].size() : 0;
                    item["edge_count"] = (g.contains("edges") && g["edges"].is_array())
                        ? g["edges"].size() : 0;
                }
                out.push_back(item);
            }
        }
        res.set_content(out.dump(), "application/json");
    });

    // GET /api/graphs/<name> — read one preset.
    svr.Get(R"(/api/graphs/([^/]+))",
            [&st](const httplib::Request& req, httplib::Response& res) {
        const std::string name = req.matches[1];
        std::lock_guard<std::mutex> lock(st.modes_config_mutex);
        if (!st.modes_config.contains(GRAPHS_KEY)
            || !st.modes_config[GRAPHS_KEY].contains(name)) {
            res.status = 404;
            res.set_content(json({{"error", "unknown graph"}, {"name", name}}).dump(),
                            "application/json");
            return;
        }
        json out = st.modes_config[GRAPHS_KEY][name];
        out["name"] = name;
        res.set_content(out.dump(), "application/json");
    });

    // PUT /api/graphs/<name> — upsert. Body: {base_mode?, nodes, edges, rounds?}.
    svr.Put(R"(/api/graphs/([^/]+))",
            [&st](const httplib::Request& req, httplib::Response& res) {
        const std::string name = req.matches[1];
        try {
            const json body = json::parse(req.body, nullptr, /*allow_exceptions=*/false);
            const auto checked = body.is_discarded()
                ? graph_sanitize::Result{json(), "request body must be valid JSON", 0}
                : graph_sanitize::sanitize(body);
            if (!checked.error.empty()) {
                std::cerr << "❌ [graphs PUT " << name << "] refused: " << checked.error << std::endl;
                res.status = 400;
                res.set_content(json({{"error", checked.error}}).dump(), "application/json");
                return;
            }
            if (checked.self_loops > 0)
                std::cerr << "⚠️ [graphs PUT " << name << "] dropped " << checked.self_loops
                          << " self-loop edge(s)" << std::endl;
            json preset = checked.preset;
            {
                std::lock_guard<std::mutex> lock(st.modes_config_mutex);
                if (!st.modes_config.contains(GRAPHS_KEY)
                    || !st.modes_config[GRAPHS_KEY].is_object())
                    st.modes_config[GRAPHS_KEY] = json::object();
                st.modes_config[GRAPHS_KEY][name] = preset;
            }
            // Phase 4: promote a user-named preset to its own selectable mode
            // (writes modes_config[name].edges + registers). No-op for pattern:
            // auto-saves and the 4 built-in mode names.
            custom_modes::apply(st, name, preset);
            bool persisted;
            {
                std::lock_guard<std::mutex> lock(st.modes_config_mutex);
                persisted = coordinator_persist_modes_locked(st);
            }
            std::cout << "🕸 [graphs/" << name << "] saved "
                      << preset["nodes"].size() << " node(s), "
                      << preset["edges"].size() << " edge(s)"
                      << (persisted ? "" : " (persistence FAILED)") << std::endl;
            preset["name"] = name;
            preset["persisted"] = persisted;
            res.set_content(preset.dump(), "application/json");
        } catch (const std::exception& e) {
            std::cerr << "❌ [graphs PUT] " << e.what() << std::endl;
            res.status = 400;
            res.set_content(json({{"error", e.what()}}).dump(), "application/json");
        }
    });

    // DELETE /api/graphs/<name> — remove a preset.
    svr.Delete(R"(/api/graphs/([^/]+))",
               [&st](const httplib::Request& req, httplib::Response& res) {
        const std::string name = req.matches[1];
        {
            std::lock_guard<std::mutex> lock(st.modes_config_mutex);
            if (!st.modes_config.contains(GRAPHS_KEY)
                || !st.modes_config[GRAPHS_KEY].contains(name)) {
                res.status = 404;
                res.set_content(json({{"error", "unknown graph"}, {"name", name}}).dump(),
                                "application/json");
                return;
            }
            st.modes_config[GRAPHS_KEY].erase(name);
        }
        // Phase 4: unregister the custom mode + drop its executor config.
        custom_modes::remove(st, name);
        bool persisted;
        {
            std::lock_guard<std::mutex> lock(st.modes_config_mutex);
            persisted = coordinator_persist_modes_locked(st);
        }
        res.set_content(json({{"deleted", name}, {"persisted", persisted}}).dump(),
                        "application/json");
    });
}
