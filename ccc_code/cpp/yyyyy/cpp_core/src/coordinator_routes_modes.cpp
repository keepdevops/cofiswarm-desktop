#include "coordinator_routes_includes.h"
#include "http_body.h"
#include "coordinator_routes_internal.h"
#include "coordinator_routes_modes_config.h"
#include "coordinator_custom_modes.h"

void register_coordinator_routes_modes(httplib::Server& svr, CoordinatorState& st) {
    svr.Get("/api/modes", [&st](const httplib::Request&, httplib::Response& res) {
        const std::string cur = modes::active();
        // Graph modes are user-named /api/graphs presets (custom_modes). Read the
        // stored preset for base_mode so a re-saved preset reports its new base.
        json presets = json::object();
        {
            std::lock_guard<std::mutex> lock(st.modes_config_mutex);
            if (st.modes_config.contains("_graph_presets")
                && st.modes_config["_graph_presets"].is_object())
                presets = st.modes_config["_graph_presets"];
        }
        json out = json::array();
        for (const auto& m : modes::list()) {
            json item = {{"name", m.name}, {"description", m.description},
                         {"active", m.name == cur}};
            if (!custom_modes::is_reserved_mode_name(m.name) && presets.contains(m.name)) {
                item["kind"] = "graph";
                std::string base = "cascade";  // same default as custom_modes::apply
                const json& preset = presets[m.name];
                if (preset.is_object() && preset.contains("base_mode")
                    && preset["base_mode"].is_string()) {
                    base = preset["base_mode"].get<std::string>();
                } else {
                    std::cerr << "[modes] preset '" << m.name
                              << "' has no usable base_mode; reporting cascade" << std::endl;
                }
                item["base_mode"] = base;
            } else {
                item["kind"] = "builtin";
            }
            out.push_back(item);
        }
        res.set_content(out.dump(), "application/json");
    });

    svr.Get("/api/modes/active", [&st](const httplib::Request&, httplib::Response& res) {
        res.set_content(json({{"mode", modes::active()}}).dump(), "application/json");
    });

    svr.Post("/api/modes/active", [&st](const httplib::Request& req, httplib::Response& res) {
        try {
            json j;
            if (!http_body::parse_object(req, res, j, "modes/active")) return;
            if (!j.contains("mode") || !j["mode"].is_string()) {
                std::cerr << "❌ [modes/active] refused: 'mode' must be a string" << std::endl;
                res.status = 400;
                res.set_content(json({{"error", "'mode' must be a string"}}).dump(), "application/json");
                return;
            }
            const std::string name = j["mode"].get<std::string>();
            if (!modes::set_active(name)) {
                json available = json::array();
                for (const auto& m : modes::list()) available.push_back(m.name);
                res.status = 404;
                res.set_content(json({
                    {"error","unknown mode"}, {"requested",name}, {"available",available}
                }).dump(), "application/json");
                return;
            }
            std::cout << "🧠 active mode switched to: " << name << std::endl;
            res.set_content(json({{"mode", name}}).dump(), "application/json");
        } catch (const std::exception& e) {
            std::cerr << "❌ [modes/active] " << e.what() << std::endl;
            res.status = 400;
            res.set_content(json({{"error", e.what()}}).dump(), "application/json");
        }
    });

    // GET /api/modes/<name>/agents — read per-mode roster
    svr.Get(R"(/api/modes/([A-Za-z0-9_-]+)/agents)",
            [&st](const httplib::Request& req, httplib::Response& res) {
        const std::string mode_name = req.matches[1];
        if (!modes::get(mode_name)) {
            res.status = 404;
            res.set_content(json({{"error","unknown mode"},{"mode",mode_name}}).dump(),
                            "application/json");
            return;
        }
        res.set_content(modes_config::build_agents_response(st, mode_name).dump(),
                        "application/json");
    });

    // PUT /api/modes/<name>/agents — write per-mode roster (body handled in modes_put.cpp)
    svr.Put(R"(/api/modes/([A-Za-z0-9_-]+)/agents)",
            [&st](const httplib::Request& req, httplib::Response& res) {
        const std::string mode_name = req.matches[1];
        if (!modes::get(mode_name)) {
            res.status = 404;
            res.set_content(json({{"error","unknown mode"},{"mode",mode_name}}).dump(),
                            "application/json");
            return;
        }
        handle_mode_agents_put(st, mode_name, req, res);
    });
}
