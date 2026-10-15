#include "proxy_configure_ports.h"
#include "proxy_configure_ports_assign.h"
#include "config/path_expand.h"
#include "stack_ports.h"
#include "proxy_models_scan.h"
#include "httplib.h"

#include <iostream>
#include <map>
#include <set>
#include <sys/socket.h>
#include <netinet/in.h>
#include <unistd.h>

// A pinned port that already answers /v1/models with this file is the
// pre-running server the pin was meant to keep. Any other listener is not.
static bool listener_has_model(int port, const std::string& model) {
    const auto slash = model.rfind('/');
    const std::string base = slash == std::string::npos ? model : model.substr(slash + 1);
    if (base.empty()) return false;
    httplib::Client cli("127.0.0.1", port);
    cli.set_connection_timeout(1);
    cli.set_read_timeout(1);
    auto response = cli.Get("/v1/models");
    return response && response->status == 200
        && response->body.find(base) != std::string::npos;
}

PortBuildResult proxy_configure_build_port_groups(
    nlohmann::json agents,
    const std::map<std::string, int>& model_affinity) {
    PortBuildResult result;
    result.agents = std::move(agents);
    std::set<int> affinity_claimed;  // affinity ports already taken this build

    std::map<std::string, int> key_to_port;
    int next_port = stack_ports::kDynamicPortBase;
    std::set<int> fixed_ports;
    for (const auto& a : result.agents) {
        if (a.contains("port") && a["port"].is_number_integer()) {
            int p = a["port"].get<int>();
            if (p > 0) fixed_ports.insert(p);
        }
    }

    // Resolve model references to absolute paths. expand_model_path handles
    // ${MATRIX_MODEL_DIR} tokens + the legacy prefix; a *bare name* (no '/', e.g.
    // "Llama-3.2-1B-Instruct-4bit" picked from the wizard catalogue) is looked up
    // against the SAME scanner that backs /api/models, so the catalogue and
    // launch always agree regardless of how deep the model is nested. Unresolved
    // names pass through so downstream validation reports them loudly.
    nlohmann::json model_catalog;   // lazily scanned once, only if a bare name appears
    bool scanned = false;
    auto resolve_model = [&](const std::string& raw) -> std::string {
        std::string p = coordinator_config::expand_model_path(raw);
        if (p.empty() || p.find('/') != std::string::npos) return p;
        if (!scanned) { model_catalog = proxy_scan_models_from_env(); scanned = true; }
        for (const auto& m : model_catalog)
            if (m.value("name", "") == p) return m.value("path", p);
        return p;
    };
    for (auto& a : result.agents) {
        if (a.contains("model") && a["model"].is_string())
            a["model"] = resolve_model(a["model"].get<std::string>());
        if (a.contains("draft_model") && a["draft_model"].is_string())
            a["draft_model"] = resolve_model(a["draft_model"].get<std::string>());
    }

    for (auto& a : result.agents) {
        if (a.value("coordinator", "") == "mlx") continue;

        // Fail loudly on a malformed agent instead of asserting deep inside
        // merge_group: operator[] on a missing key aborts the whole proxy
        // (SIGABRT), which drops :3002 and makes the coordinator unreachable
        // from the UI. name/model/context are required to spawn any server.
        auto reject = [&](const std::string& msg) {
            result.ok = false;
            result.status = 400;
            result.body = {{"error", msg}, {"agent", a.value("name", std::string("<unnamed>"))}};
            return result;
        };
        if (!a.contains("name") || !a["name"].is_string() || a["name"].get<std::string>().empty())
            return reject("Agent is missing a non-empty string 'name'.");
        if (!a.contains("model") || !a["model"].is_string() || a["model"].get<std::string>().empty())
            return reject("Agent '" + a["name"].get<std::string>() + "' is missing a non-empty string 'model'.");
        if (!a.contains("context") || !a["context"].is_number_integer())
            return reject("Agent '" + a["name"].get<std::string>()
                          + "' is missing an integer 'context' (KV/context window size).");

        std::string model = a["model"].get<std::string>();
        std::string sg    = a.value("server_group", "");
        std::string bk = a.contains("backend") && !a["backend"].get<std::string>().empty()
                         ? a["backend"].get<std::string>()
                         : a.contains("engine") && !a["engine"].get<std::string>().empty()
                           ? a["engine"].get<std::string>()
                           : std::string(ports_assign::ends_with_gguf(model) ? "llama" : "mlx");
        int fixed_port = a.contains("port") ? a["port"].get<int>() : -1;
        std::string key = ports_assign::assign_key(bk, model, sg, fixed_port);

        auto pick_port = [&](int preferred) -> int {
            if (preferred > 0 && ports_assign::is_port_available(preferred) && !fixed_ports.count(preferred))
                return preferred;
            while (fixed_ports.count(next_port) || !ports_assign::is_port_available(next_port)) ++next_port;
            return next_port++;
        };

        if (!key_to_port.count(key)) {
            // Port affinity: if this exact backend+model already runs on a port,
            // reuse it (even though that port is "busy" — it's our own server) so
            // the incremental diff can see the group as unchanged. Skip if the
            // port was already claimed by another group this build.
            auto aff = model_affinity.find(bk + "|" + model);
            bool used_affinity = false;
            if (bk != "docker" && fixed_port <= 0 && aff != model_affinity.end()
                && !affinity_claimed.count(aff->second) && !fixed_ports.count(aff->second)) {
                key_to_port[key] = aff->second;
                affinity_claimed.insert(aff->second);
                fixed_ports.insert(aff->second);  // keep auto-assign away from it
                used_affinity = true;
            }
            if (used_affinity) {
                // handled
            } else if (bk == "docker") {
                key_to_port[key] = PROXY_CONFIGURE_DOCKER_PORT;
            } else if (fixed_port > 0 &&
                       (ports_assign::is_port_available(fixed_port)
                        || listener_has_model(fixed_port, model))) {
                // A free pin, or a listener that already serves this model, stays.
                key_to_port[key] = fixed_port;
            } else if (fixed_port > 0) {
                int alt = pick_port(-1);
                std::cerr << "[Configure] port " << fixed_port
                          << " is in use and does not serve " << model
                          << "; assigning :" << alt << "\n";
                key_to_port[key] = alt;
            } else if (bk == "docker-vllm" || bk == "mlx" || bk == "vllm") {
                key_to_port[key] = pick_port(-1);
            } else {
                while (fixed_ports.count(next_port) || !ports_assign::is_port_available(next_port)) ++next_port;
                key_to_port[key] = next_port++;
            }
        }

        int port = key_to_port[key];
        a["port"] = port;
        if (!ports_assign::merge_group(result.pgs[port], a, bk, model, port, result))
            return result;
    }

    result.ok = true;
    result.status = 200;
    return result;
}
