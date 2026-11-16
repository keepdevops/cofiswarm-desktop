#include "proxy_configure_idempotent.h"

#include "matrix_env.h"

#include "httplib.h"

#include <fstream>
#include <iostream>
#include <map>
#include <set>
#include <sstream>
#include <string>

using json = nlohmann::json;

namespace {

bool ends_with_gguf(const std::string& s) {
    return s.size() > 5 && s.compare(s.size() - 5, 5, ".gguf") == 0;
}

// Derive the backend exactly as proxy_configure_ports_build.cpp does, so the
// signatures computed from the request and from the persisted config match.
std::string agent_backend(const json& a) {
    if (a.contains("backend") && a["backend"].is_string() && !a["backend"].get<std::string>().empty())
        return a["backend"].get<std::string>();
    if (a.contains("engine") && a["engine"].is_string() && !a["engine"].get<std::string>().empty())
        return a["engine"].get<std::string>();
    std::string model = a.value("model", "");
    return ends_with_gguf(model) ? "llama" : "mlx";
}

// Canonical signature: for each port, {backend|model|sorted(names)}, ports
// sorted. Captures roster/model/pattern changes; representation-only diffs (e.g.
// a missing port) fall to "changed", which is the safe direction — a redundant
// reconfigure is protected by the in-flight gate; a false "unchanged" is not.
std::string signature(const json& agents) {
    if (!agents.is_array()) return "";
    // port -> (backend, model, set<names>)
    std::map<int, std::tuple<std::string, std::string, std::set<std::string>>> byPort;
    for (const auto& a : agents) {
        if (!a.contains("port") || !a["port"].is_number_integer()) return "";  // unresolved → changed
        int port = a["port"].get<int>();
        std::string name = a.value("name", "");
        std::string model = a.value("model", "");
        std::string bk = agent_backend(a);
        auto& e = byPort[port];
        std::get<0>(e) = bk;
        std::get<1>(e) = model;
        std::get<2>(e).insert(name);
    }
    std::ostringstream out;
    for (const auto& [port, e] : byPort) {
        out << port << '|' << std::get<0>(e) << '|' << std::get<1>(e) << '|';
        for (const auto& n : std::get<2>(e)) out << n << ',';
        out << ';';
    }
    return out.str();
}

bool coordinator_healthy() {
    try {
        httplib::Client cli("127.0.0.1", g_env.coordinator_port);
        cli.set_connection_timeout(1);
        cli.set_read_timeout(2);
        auto r = cli.Get("/api/health");
        return r && r->status == 200;
    } catch (const std::exception& e) {
        std::cerr << "[Configure] coordinator health probe failed: " << e.what() << std::endl;
        return false;
    }
}

}  // namespace

bool proxy_configure_unchanged(const json& agents, const std::string& /*proj*/) {
    std::ifstream in(g_env.active_config_path);
    if (!in) return false;  // no active config yet → must configure

    json active;
    try {
        std::stringstream ss;
        ss << in.rdbuf();
        active = json::parse(ss.str());
    } catch (const std::exception& e) {
        std::cerr << "[Configure] idempotency: cannot parse active config ("
                  << e.what() << ") — reconfiguring.\n";
        return false;
    }

    if (!active.contains("agents")) return false;

    std::string want = signature(agents);
    std::string have = signature(active["agents"]);
    if (want.empty() || want != have) return false;

    // Config matches; only skip if the swarm is actually alive.
    if (!coordinator_healthy()) {
        std::cerr << "[Configure] idempotency: config unchanged but coordinator "
                     "not healthy — reconfiguring.\n";
        return false;
    }

    std::cout << "[Configure] Requested config matches the live swarm — skipping respawn.\n";
    return true;
}
