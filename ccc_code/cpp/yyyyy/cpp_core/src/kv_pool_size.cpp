#include "kv_pool_size.h"

#include "httplib.h"
#include "json.hpp"

#include <chrono>
#include <iostream>
#include <map>
#include <mutex>

namespace kv_pool {
namespace {

// Re-read after this long, so a server respawned with a new -c is noticed.
constexpr auto kTtl = std::chrono::seconds(30);

struct Cached {
    int tokens = 0;
    std::chrono::steady_clock::time_point at;
};

std::mutex g_mu;
std::map<int, Cached> g_cache;

// With --kv-unified, /props reports each slot's n_ctx as the WHOLE pool
// (pressure_snapshot_llama.cpp has the measurement).
int read_props(int port) {
    httplib::Client cli("127.0.0.1", port);
    cli.set_connection_timeout(2);
    cli.set_read_timeout(5);
    auto r = cli.Get("/props");
    if (!r || r->status != 200) {
        std::cerr << "⚠️  [kv-pool] :" << port << " /props "
                  << (r ? "HTTP " + std::to_string(r->status) : std::string("unreachable"))
                  << "; requests to it are not gated" << std::endl;
        return 0;
    }
    const auto j = nlohmann::json::parse(r->body, nullptr, /*allow_exceptions=*/false);
    const auto& dgs = j.is_object() ? j.value("default_generation_settings", nlohmann::json::object())
                                    : nlohmann::json::object();
    const int n_ctx = dgs.is_object() ? dgs.value("n_ctx", 0) : 0;
    if (n_ctx <= 0)
        std::cerr << "⚠️  [kv-pool] :" << port << " /props has no n_ctx; requests to it are not gated"
                  << std::endl;
    return n_ctx;
}

}  // namespace

int pool_tokens(const Agent& agent) {
    if (agent.kv_token_budget > 0) return agent.kv_token_budget;  // explicit override
    if (agent.engine != "llama") return 0;                        // vLLM / MLX pace themselves
    const auto now = std::chrono::steady_clock::now();
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_cache.find(agent.port);
        if (it != g_cache.end() && now - it->second.at < kTtl) return it->second.tokens;
    }
    const int tokens = read_props(agent.port);
    std::lock_guard<std::mutex> lk(g_mu);
    g_cache[agent.port] = Cached{tokens, now};
    return tokens;
}

}  // namespace kv_pool
