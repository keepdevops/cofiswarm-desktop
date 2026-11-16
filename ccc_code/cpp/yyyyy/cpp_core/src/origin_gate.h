#pragma once
// One origin rule for every local service (proxy, coordinator; the Python
// services mirror it in orchestration/http_cors.py).
//
// Every service used to answer Access-Control-Allow-Origin: * and never looked
// at Origin or Host. Binding to loopback does not help against the user's own
// browser: any page they visited could run prompts, read RAG, reconfigure or
// shut down the swarm (a text/plain POST needs no preflight), and a DNS-rebound
// domain could do the same from its own origin.
//
//  - A request with an Origin must come from the UI: http://localhost:<ui> or
//    http://127.0.0.1:<ui>, plus any in MATRIX_ALLOWED_ORIGINS (comma list).
//    Requests without one (curl, brewctl, service-to-service) pass.
//  - While the services bind to loopback, Host must be loopback too. A
//    non-loopback MATRIX_BIND_HOST is the explicit network opt-in, where LAN
//    clients use the LAN name, so the Host check is off there.
// Refusals are a logged 403 before any route runs; an allowed origin is echoed
// back instead of "*".

#include "httplib.h"

#include <cstdlib>
#include <functional>
#include <iostream>
#include <set>
#include <sstream>
#include <string>

namespace origin_gate {

inline bool loopback_name(const std::string& h) {
    return h == "localhost" || h == "127.0.0.1" || h == "::1" || h == "[::1]";
}

// "host:port", "[v6]:port" or "host" → the host part.
inline std::string host_name(const std::string& host) {
    if (!host.empty() && host[0] == '[') {
        const auto close = host.find(']');
        return close == std::string::npos ? host : host.substr(0, close + 1);
    }
    return host.substr(0, host.find(':'));
}

struct Policy {
    std::set<std::string> origins;
    bool check_host = true;

    static Policy make(int ui_port, const std::string& extra_csv, const std::string& bind_host) {
        Policy p;
        p.origins.insert("http://localhost:" + std::to_string(ui_port));
        p.origins.insert("http://127.0.0.1:" + std::to_string(ui_port));
        std::stringstream ss(extra_csv);
        for (std::string o; std::getline(ss, o, ',');) {
            const auto b = o.find_first_not_of(" \t"), e = o.find_last_not_of(" \t");
            if (b != std::string::npos) p.origins.insert(o.substr(b, e - b + 1));
        }
        p.check_host = bind_host.empty() ? false : loopback_name(bind_host);
        return p;
    }
};

// Empty when the request may proceed; otherwise why it was refused.
inline std::string refusal(const Policy& p, const std::string& origin, const std::string& host) {
    if (!origin.empty() && !p.origins.count(origin))
        return "origin '" + origin + "' is not this app's UI";
    if (p.check_host && !loopback_name(host_name(host)))
        return "host '" + host + "' is not this machine (loopback only)";
    return "";
}

// Install as the server's pre-routing handler. `also` runs first for every
// request (the coordinator counts requests there).
inline void install(httplib::Server& svr, Policy policy, const char* service,
                    std::function<void(const httplib::Request&)> also = {}) {
    std::cerr << "[" << service << "] origin rule: " << policy.origins.size() << " UI origin(s), host check "
              << (policy.check_host ? "on" : "off (non-loopback bind)") << std::endl;
    svr.set_pre_routing_handler([policy = std::move(policy), service, also](
            const httplib::Request& req, httplib::Response& res) {
        if (also) also(req);
        const std::string origin = req.get_header_value("Origin");
        const std::string why = refusal(policy, origin, req.get_header_value("Host"));
        if (!why.empty()) {
            std::cerr << "🛑 [" << service << "] refused " << req.method << " " << req.path
                      << ": " << why << std::endl;
            res.status = 403;
            res.set_content(R"({"error":"request refused: not from this app's UI"})", "application/json");
            return httplib::Server::HandlerResponse::Handled;
        }
        if (!origin.empty()) {
            res.set_header("Access-Control-Allow-Origin", origin);
            res.set_header("Vary", "Origin");
        }
        return httplib::Server::HandlerResponse::Unhandled;
    });
}

inline Policy from_env(int ui_port) {
    const char* extra = std::getenv("MATRIX_ALLOWED_ORIGINS");
    const char* bind  = std::getenv("MATRIX_BIND_HOST");
    // An unset bind host means the binary's own 0.0.0.0 default (see CLAUDE.md).
    return Policy::make(ui_port, extra ? extra : "", bind && bind[0] ? bind : "0.0.0.0");
}

} // namespace origin_gate
