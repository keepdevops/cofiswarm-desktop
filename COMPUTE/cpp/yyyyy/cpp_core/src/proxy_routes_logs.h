#pragma once
// Inline logs route — included only by proxy_routes.cpp.

#include "proxy_stores.h"
#include "cari_store/agent_logs_repo.h"
#include "proxy_logs_ports.h"
#include "httplib.h"
#include "json.hpp"

#include <functional>
#include <iostream>
#include <string>
#include <vector>

namespace proxy_logs {

using json = nlohmann::json;

// Log locations come from g_stores (built once at startup), not the project root.
inline void register_route(httplib::Server& svr, const std::string& /*proj_root*/) {
    svr.Get("/api/logs", [](const httplib::Request& req, httplib::Response& res) {
        std::string raw = req.has_param("ports") ? req.get_param_value("ports")
                        : req.has_param("port")  ? req.get_param_value("port") : "";
        if (raw.empty()) {
            res.status = 400;
            res.set_content("{\"error\":\"Query param ports required\"}", "application/json");
            return;
        }
        std::vector<int> ports;
        std::string bad;
        if (!parse_ports(raw, ports, bad)) {
            std::cerr << "[logs] refused: '" << bad << "' is not a port" << std::endl;
            res.status = 400;
            res.set_content(json{{"error", "'ports' must be port numbers separated by commas"},
                                 {"bad", bad}}.dump(), "application/json");
            return;
        }
        const auto& agent_logs = g_stores.agent_logs;
        const auto& legacy_logs = g_stores.launcher_logs;
        json logs = json::array();
        for (const int port : ports) {
            std::string lp = agent_logs.path_for_port(port);
            if (!agent_logs.exists(lp)) lp = legacy_logs.path_for_port(port);
            std::vector<std::string> lines;
            json out = json::array();
            if (agent_logs.tail(lp, 80, lines)) {
                for (auto& l : lines) out.push_back(std::move(l));
            } else {
                out.push_back("(file not found: " + lp + ")");
            }
            logs.push_back({{"port", port}, {"lines", out}});
        }
        res.set_content(json{{"logs", logs}}.dump(), "application/json");
    });
}

} // namespace proxy_logs
