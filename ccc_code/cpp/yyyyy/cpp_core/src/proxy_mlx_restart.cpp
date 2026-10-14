#include "proxy_mlx_restart.h"

#include "proxy_configure_diff.h"
#include "proxy_configure_health.h"
#include "proxy_configure_internal.h"
#include "proxy_configure_kill_prepare.h"

#include <iostream>
#include <map>
#include <vector>

using json = nlohmann::json;

json proxy_restart_mlx_servers(const std::string& proj) {
    // Share configure's entry gate: a restart racing a configure would kill
    // servers it is spawning (or respawn ones it just stopped).
    bool expected = false;
    if (!g_configure_progress.active.compare_exchange_strong(expected, true)) {
        std::cerr << "[clear-cache] MLX restart skipped: a configure is in progress\n";
        return {{"status", "skipped"}, {"reason", "configure in progress"}};
    }
    struct ActiveGuard { ~ActiveGuard() { g_configure_progress.active.store(false); } } guard;

    std::map<int, PortGroup> mlx;
    for (const auto& [port, g] : proxy_configure_active_port_groups(proj))
        if (g.backend == "mlx") mlx.emplace(port, g);
    if (mlx.empty()) return {{"status", "none"}, {"ports", json::array()}};

    std::vector<int> ports;
    for (const auto& [port, g] : mlx) ports.push_back(port);

    try {
        // Owner-marked listeners only; waits for each port to stop answering.
        proxy_configure_prepare_and_kill_ports(ports, proj);
        spawn_inference_servers(mlx, proj);
    } catch (const std::exception& e) {
        std::cerr << "[clear-cache] MLX restart failed: " << e.what() << "\n";
        return {{"status", "error"}, {"error", e.what()}, {"ports", ports}};
    }
    std::cout << "[clear-cache] MLX servers restarted on " << ports.size() << " port(s)\n";
    return {{"status", "restarting"}, {"ports", ports}};
}
