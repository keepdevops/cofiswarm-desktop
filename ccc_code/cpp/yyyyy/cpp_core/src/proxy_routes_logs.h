#pragma once
// Inline logs route — included only by proxy_routes.cpp.

#include "proxy_file_io.h"
#include "proxy_logs_ports.h"
#include "httplib.h"
#include "json.hpp"

#include <functional>
#include <iostream>
#include <string>
#include <vector>
#include <unistd.h>

namespace proxy_logs {

using json = nlohmann::json;
using CorsFn = std::function<void(httplib::Response&)>;

inline void register_route(httplib::Server& svr, CorsFn cors, const std::string& proj_root) {
    svr.Get("/api/logs", [cors, proj_root](const httplib::Request& req, httplib::Response& res) {
        cors(res);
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
        json logs = json::array();
        for (const int port : ports) {
            const std::string tok = std::to_string(port);
            std::string lp = proj_root + "/agent_logs/" + tok + ".log";
            if (access(lp.c_str(), F_OK) != 0) lp = proj_root + "/logs/" + tok + ".log";
            logs.push_back({{"port", port}, {"lines", proxy_tail_log_lines(lp, 80)}});
        }
        res.set_content(json{{"logs", logs}}.dump(), "application/json");
    });
}

} // namespace proxy_logs
