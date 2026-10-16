// MLX half of GET /api/kv/slots. mlx_lm has no slots: it keeps finished
// prompts in an LRU prompt cache, one entry per session, and holds in-flight
// KV in its allocator. ccc_inf/backends/mlx_lm_metrics_server.py reports both
// at GET /kv; this joins each cached session to an agent on the port.
#include "kv_slots.h"

#include <iostream>
#include <map>

using json = nlohmann::json;

namespace kv_slots {
namespace {

// The agent whose system prompt opens this session. A cached prompt starts
// with the chat template and then the system prompt verbatim, so the longest
// matching system-prompt prefix wins; none matching leaves it unattributed.
const Agent* match_agent(const std::string& head, const std::vector<const Agent*>& agents) {
    const Agent* best = nullptr;
    size_t best_len = 0;
    for (const Agent* a : agents) {
        const std::string probe = a->system_prompt.substr(0, 64);
        if (probe.size() < 8 || probe.size() <= best_len) continue;
        if (head.find(probe) != std::string::npos) { best = a; best_len = probe.size(); }
    }
    return best;
}

}  // namespace

json query_mlx_port(int port, const std::vector<const Agent*>& agents) {
    json names = json::array();
    for (const Agent* a : agents) names.push_back(a->name);
    json out = {{"port", port}, {"backend", "mlx"}, {"names", names}, {"ok", false}};

    httplib::Client cli("127.0.0.1", port);
    cli.set_connection_timeout(2);
    cli.set_read_timeout(3);
    auto r = cli.Get("/kv");
    if (!r || r->status != 200) {
        out["error"] = !r ? std::string("MLX server unreachable")
                     : r->status == 404
                         ? std::string("no /kv: MLX server not started via mlx_lm_metrics_server.py")
                         : "/kv returned HTTP " + std::to_string(r->status);
        std::cerr << "⚠️  [kv/slots:" << port << "] " << out["error"].get<std::string>() << std::endl;
        return out;
    }
    json kv;
    try {
        kv = json::parse(r->body);
    } catch (const std::exception& e) {
        out["error"] = std::string("unparseable /kv: ") + e.what();
        std::cerr << "⚠️  [kv/slots:" << port << "] " << out["error"].get<std::string>() << std::endl;
        return out;
    }
    if (!kv.value("ok", false)) {
        out["error"] = kv.value("error", std::string("MLX /kv reported failure"));
        return out;
    }

    const json pc = kv.value("prompt_cache", json::object());
    json sessions = json::array();
    std::map<std::string, long> agent_bytes, agent_tokens;
    for (const auto& e : pc.value("entries", json::array())) {
        const Agent* a = match_agent(e.value("head", std::string()), agents);
        json row = {{"type", e.value("type", std::string())},
                    {"kv_tokens", e.value("tokens", 0L)},
                    {"kv_bytes", e.value("bytes", 0L)},
                    {"agent", a ? json(a->name) : json(nullptr)}};
        if (a) {
            agent_bytes[a->name] += row["kv_bytes"].get<long>();
            agent_tokens[a->name] += row["kv_tokens"].get<long>();
        }
        sessions.push_back(std::move(row));   // the prompt head itself is not forwarded
    }
    out["ok"]                 = true;
    out["active_bytes"]       = kv.value("active_bytes", 0L);
    out["peak_bytes"]         = kv.value("peak_bytes", 0L);
    out["cache_bytes"]        = kv.value("cache_bytes", 0L);
    out["prompt_cache_bytes"] = pc.value("bytes", 0L);
    out["sessions"]           = std::move(sessions);
    out["agents"]             = agent_tokens;
    out["agent_bytes"]        = agent_bytes;
    return out;
}

}  // namespace kv_slots
