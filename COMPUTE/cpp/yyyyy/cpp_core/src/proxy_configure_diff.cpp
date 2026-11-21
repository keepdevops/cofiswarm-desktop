#include "proxy_configure_diff.h"
#include "proxy_memory_budget_apply.h"
#include "proxy_configure_ports.h"
#include "proxy_configure_reuse.h"
#include "matrix_env.h"
#include "httplib.h"
#include "cari_store/swarm_config_repo.h"

#include <iostream>

using json = nlohmann::json;

namespace {

// Load the persisted active config's agents array (empty on any failure).
json load_active_agents(const std::string& /*proj*/) {
    const cari_store::SwarmConfigRepo active(g_env.active_config_path);
    if (!active.exists()) return json::array();  // first configure: nothing running
    json agents;
    if (!active.agents(agents)) {  // the repo logs why
        std::cerr << "[Configure] diff: cannot use active config — treating every server as new\n";
        return json::array();
    }
    return agents;
}

// Is a server currently answering on this port? llama/mlx/vllm all serve some
// HTTP endpoint; we only need to know the socket is live and responding.
bool port_alive(int port) {
    httplib::Client cli("127.0.0.1", port);
    cli.set_connection_timeout(1);
    cli.set_read_timeout(1);
    if (auto r = cli.Get("/health")) return true;
    if (auto r = cli.Get("/v1/models")) return true;  // vLLM/OpenAI-style
    return false;
}

}  // namespace

bool proxy_configure_roster_unchanged(const json& want_agents, const std::string& proj) {
    json have = load_active_agents(proj);
    if (!have.is_array() || !want_agents.is_array()
        || have.size() != want_agents.size())
        return false;

    // max_concurrency is derived at write-time (proxy_configure_ports_write), so
    // it differs between a fresh request and the persisted config even when the
    // user changed nothing — normalize it out before comparing.
    auto norm = [](json a) { if (a.is_object()) a.erase("max_concurrency"); return a; };

    std::map<std::string, json> hmap;
    for (const auto& a : have) {
        if (!a.is_object() || !a.contains("name")) return false;
        hmap[a["name"].get<std::string>()] = norm(a);
    }
    for (const auto& a : want_agents) {
        if (!a.is_object() || !a.contains("name")) return false;
        auto it = hmap.find(a["name"].get<std::string>());
        if (it == hmap.end() || norm(a) != it->second) return false;
    }
    return true;
}

std::map<std::string, int> proxy_configure_active_model_ports(const std::string& proj) {
    std::map<std::string, int> out;
    for (const auto& g : proxy_configure_active_port_groups(proj))
        out[g.second.backend + "|" + g.second.model] = g.first;
    return out;
}

std::map<int, PortGroup> proxy_configure_active_port_groups(const std::string& proj) {
    json agents = load_active_agents(proj);
    if (agents.empty()) return {};
    auto built = proxy_configure_build_port_groups(agents);  // active agents carry pinned ports
    if (!built.ok) return {};
    return built.pgs;
}

ConfigureDiff proxy_configure_compute_diff(const std::map<int, PortGroup>& want,
                                           const std::string& proj) {
    ConfigureDiff d;
    std::map<int, PortGroup> have = proxy_configure_active_port_groups(proj);
    // `want` carries the memory budget; plan the running roster the same way or
    // every budgeted field (ctx_cap, cache_ram_mib) reads as changed and an
    // identical reconfigure respawns every server.
    proxy_apply_memory_budget(have, /*log=*/false);

    for (const auto& [port, g] : want) {
        auto it = have.find(port);
        bool same = it != have.end() && proxy_configure_can_keep(it->second, g);
        if (same && port_alive(port)) {
            d.unchanged.push_back(port);
            if (it->second.cache_ram_mib != g.cache_ram_mib)
                std::cout << "[Configure] keeping :" << port << " — prompt cache share "
                          << it->second.cache_ram_mib << " -> " << g.cache_ram_mib
                          << " MiB applies at its next restart" << std::endl;
        } else {
            if (it != have.end() && port_alive(port)) d.to_kill.push_back(port);  // changed → restart
            d.to_spawn[port] = g;
        }
    }
    // Live ports no longer in the roster → stop them.
    for (const auto& [port, g] : have)
        if (!want.count(port) && port_alive(port))
            d.to_kill.push_back(port);

    return d;
}
