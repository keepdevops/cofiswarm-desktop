#include "coordinator_kv_ops.h"
#include "httplib.h"

#include <future>
#include <iostream>
#include <map>

using json = nlohmann::json;

namespace coordinator_kv_ops {

std::map<int, int> agent_port_slots(const std::vector<Agent>& agents) {
    std::map<int, int> port_slots;
    for (const auto& a : agents) port_slots[a.port]++;
    return port_slots;
}

std::map<int, std::string> agent_port_engines(const std::vector<Agent>& agents) {
    std::map<int, std::string> port_engines;
    for (const auto& a : agents) port_engines[a.port] = a.engine;
    return port_engines;
}

namespace {

struct EraseResult { int attempted = 0; int cleared = 0; };

// The server's own slot count. Agents per port is NOT the slot count: an
// agent's `parallel` override gives one agent several slots (scout: 1 agent,
// 3 slots), and erasing only slot 0 left the rest full. `fallback` (the agent
// count) is used only when /props cannot be read, and that is logged.
int server_slot_count(httplib::Client& cli, int port, int fallback) {
    if (auto r = cli.Get("/props"); r && r->status == 200) {
        try {
            int n = json::parse(r->body).value("total_slots", 0);
            if (n > 0) return n;
        } catch (const std::exception& e) {
            std::cerr << "⚠️  [kv] port " << port << " /props parse: " << e.what() << std::endl;
        }
    }
    std::cerr << "⚠️  [kv] port " << port << ": no total_slots from /props; erasing "
              << fallback << " slot(s) by agent count" << std::endl;
    return fallback;
}

EraseResult erase_all_slots(httplib::Client& cli, int port, int fallback) {
    EraseResult r;
    r.attempted = server_slot_count(cli, port, fallback);
    for (int s = 0; s < r.attempted; ++s) {
        auto resp = cli.Post("/slots/" + std::to_string(s) + "?action=erase",
                             "", "application/json");
        if (resp && resp->status == 200) ++r.cleared;
        else std::cerr << "⚠️  [kv] port " << port << " slot " << s << " erase failed ("
                       << (resp ? std::to_string(resp->status) : "no response") << ")" << std::endl;
    }
    return r;
}

httplib::Client make_client(int port) {
    httplib::Client cli("127.0.0.1", port);
    cli.set_connection_timeout(5);
    cli.set_read_timeout(10);
    return cli;
}

}  // namespace

std::map<int, std::string> clear_kv_on_ports(
    const std::map<int, int>& port_slots,
    const std::map<int, std::string>& port_engines) {
    std::vector<std::future<std::pair<int, std::string>>> futures;
    for (const auto& kv : port_slots) {
        const int port = kv.first, agent_count = kv.second;  // C++17: no capturing bindings
        auto eit = port_engines.find(port);
        const std::string engine = eit != port_engines.end() ? eit->second : "";
        futures.push_back(std::async(std::launch::async, [port, agent_count, engine]() {
            std::string result;
            try {
                auto cli = make_client(port);
                if (engine == "vllm") {
                    // vLLM has no per-slot erase; reset its automatic prefix cache.
                    auto r = cli.Post("/reset_prefix_cache", "", "application/json");
                    result = (r && r->status == 200) ? "cleared" : "partial";
                } else if (engine == "mlx") {
                    // mlx_lm.server has no slot API; the proxy's /api/clear-cache
                    // restarts it instead (proxy_mlx_restart.h).
                    result = "skipped: mlx has no slot API";
                } else {
                    auto er = erase_all_slots(cli, port, agent_count);
                    result = (er.cleared == er.attempted) ? "cleared" : "partial";
                }
            } catch (const std::exception& e) {
                std::cerr << "❌ KV clear error on port " << port
                          << ": " << e.what() << std::endl;
                result = std::string("error: ") + e.what();
            }
            return std::make_pair(port, result);
        }));
    }
    std::map<int, std::string> port_results;
    for (auto& fut : futures) {
        auto pr = fut.get();
        port_results[pr.first] = pr.second;
        std::cout << "  port " << pr.first << ": " << pr.second << std::endl;
    }
    return port_results;
}

json evict_slots_on_ports(const std::map<int, int>& port_slots) {
    std::vector<std::future<std::pair<int, json>>> futures;
    for (const auto& kv : port_slots) {
        const int port = kv.first, agent_count = kv.second;
        futures.push_back(std::async(std::launch::async, [port, agent_count]() {
            json result;
            try {
                auto cli = make_client(port);
                auto er = erase_all_slots(cli, port, agent_count);
                result["slots_attempted"] = er.attempted;
                result["slots_cleared"] = er.cleared;
                result["status"] = (er.cleared == er.attempted) ? "ok" : "partial";
            } catch (const std::exception& e) {
                std::cerr << "❌ [evict] port " << port << ": " << e.what() << std::endl;
                result["status"] = std::string("error: ") + e.what();
                result["slots_cleared"] = 0;
            }
            return std::make_pair(port, result);
        }));
    }
    json ports_out = json::object();
    for (auto& fut : futures) {
        auto pr = fut.get();
        ports_out[std::to_string(pr.first)] = pr.second;
    }
    return ports_out;
}

}  // namespace coordinator_kv_ops
