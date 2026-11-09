#include "proxy_routes.h"
#include "http_body.h"
#include "proxy_routes_system.h"
#include "proxy_routes_logs.h"
#include "proxy_configure.h"
#include "proxy_configure_health.h"
#include "proxy_shutdown_swarm.h"
#include "proxy_file_io.h"
#include "proxy_models_scan.h"
#include "proxy_routes_convert.h"
#include "proxy_routes_orchestrate.h"
#include "matrix_env.h"
#include "host_memory.h"

#include "httplib.h"
#include "json.hpp"

#include <cstdlib>
#include <iostream>
#include <string>

using json = nlohmann::json;

void register_proxy_routes(httplib::Server& svr, const std::string& proj_root) {
    auto cors = [](httplib::Response& res) {
        res.set_header("Access-Control-Allow-Origin", "*");
    };

    svr.Options(R"(/.*)", [&cors](const httplib::Request&, httplib::Response& res) {
        cors(res);
        res.set_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
        res.set_header("Access-Control-Allow-Headers", "Content-Type");
        res.status = 204;
    });

    svr.Get("/api/models", [&cors](const httplib::Request&, httplib::Response& res) {
        cors(res);
        try {
            json models = proxy_scan_models_from_env();
            proxy_append_docker_models(models);
            res.set_content(models.dump(), "application/json");
        } catch (const std::exception& e) {
            res.status = 500;
            res.set_content(json{{"error", e.what()}}.dump(), "application/json");
        }
    });

    svr.Get("/api/swarm-config", [&cors, &proj_root](const httplib::Request&, httplib::Response& res) {
        cors(res);
        // Serve the ACTIVE config the coordinator is actually running so the UI
        // reflects the live agent roster and ports (the real architect port,
        // etc.). The static swarm-config.json is only the default profile; once
        // /api/configure runs a different profile (e.g. highquality), the two
        // diverge and the UI would otherwise probe stale ports. Fall back to the
        // default file when no configure has run yet.
        const std::string fallback = proj_root + "/swarm-config.json";
        try {
            res.set_content(proxy_read_file_text(g_env.active_config_path), "application/json");
        } catch (const std::exception& e) {
            std::cerr << "[swarm-config] active config unavailable ("
                      << e.what() << "); serving default " << fallback << "\n";
            try {
                res.set_content(proxy_read_file_text(fallback), "application/json");
            } catch (const std::exception& e2) {
                std::cerr << "[swarm-config] default config also unreadable: "
                          << e2.what() << "\n";
                res.status = 500;
                res.set_content(json{{"error", e2.what()}}.dump(), "application/json");
            }
        }
    });

    svr.Post("/api/configure", [&cors, &proj_root](const httplib::Request& req, httplib::Response& res) {
        cors(res);
        json body;
        if (!http_body::parse_object(req, res, body, "configure")) return;
        try {
            auto result = handle_configure(body, proj_root);
            res.status = result.http_status;
            res.set_content(result.body.dump(), "application/json");
        } catch (const std::exception& e) {
            std::cerr << "[Configure] Error: " << e.what() << "\n";
            res.status = 500;
            res.set_content(json{{"error", std::string(e.what())}}.dump(), "application/json");
        }
    });

    svr.Get("/api/configure/status", [&cors](const httplib::Request&, httplib::Response& res) {
        cors(res);
        res.set_content(g_configure_progress.to_json().dump(), "application/json");
    });

    svr.Post("/api/shutdown-swarm", [&cors](const httplib::Request&, httplib::Response& res) {
        cors(res);
        try {
            res.set_content(proxy_shutdown_swarm().dump(), "application/json");
        } catch (const std::exception& e) {
            std::cerr << "[Shutdown] Error: " << e.what() << "\n";
            res.status = 500;
            res.set_content(json{{"error", std::string(e.what())}}.dump(), "application/json");
        }
    });

    svr.Get("/api/memory", [&cors](const httplib::Request&, httplib::Response& res) {
        cors(res);
        res.set_content(host_memory_snapshot().dump(), "application/json");
    });

    proxy_logs::register_route(svr, cors, proj_root);
    register_proxy_orchestrate_routes(svr);
    register_convert_routes(svr, proj_root);
    register_proxy_system_routes(svr, proj_root);
}
