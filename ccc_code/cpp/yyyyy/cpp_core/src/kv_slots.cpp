#include "kv_slots.h"

#include <chrono>
#include <future>
#include <iostream>
#include <mutex>
#include <sstream>
#include <utility>

using json = nlohmann::json;

namespace kv_slots {
namespace {

struct Entry {
    std::string agent;
    long prompt_tokens = -1, completion_tokens = -1, cached_tokens = -1;
    std::chrono::steady_clock::time_point at;
};

std::mutex g_mu;
std::map<std::pair<int, int>, Entry> g_ledger;   // (port, slot) -> last request

long now_ms_since(std::chrono::steady_clock::time_point t) {
    return static_cast<long>(std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - t).count());
}

json query_port(int port, const std::vector<std::string>& names) {
    json out = {{"port", port}, {"names", names}, {"ok", false}};
    httplib::Client cli("127.0.0.1", port);
    cli.set_connection_timeout(2);
    cli.set_read_timeout(3);
    auto r = cli.Get("/metrics");
    if (!r || r->status != 200) {
        out["error"] = r ? "/metrics returned HTTP " + std::to_string(r->status)
                         : std::string("llama-server unreachable");
        std::cerr << "⚠️  [kv/slots:" << port << "] " << out["error"].get<std::string>() << std::endl;
        return out;
    }
    const SlotMetrics m = parse_metrics(r->body);
    if (!m.ok) {
        out["error"] = "no per-slot KV series: build llama-server with "
                       "ccc_scripts/llama-patches/kv-cache-metrics.patch";
        return out;
    }

    std::map<int, Entry> by_slot;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (const auto& kv : g_ledger)
            if (kv.first.first == port) by_slot[kv.first.second] = kv.second;
    }

    json slots = json::array();
    std::map<std::string, long> per_agent;
    for (const auto& s : m.slots) {
        json row = {{"slot", s.first}, {"kv_tokens", s.second}, {"agent", nullptr}};
        if (m.capacity > 0) row["share"] = static_cast<double>(s.second) / m.capacity;
        auto it = by_slot.find(s.first);
        if (it != by_slot.end()) {
            const Entry& e = it->second;
            row["agent"]             = e.agent;
            row["prompt_tokens"]     = e.prompt_tokens;
            row["completion_tokens"] = e.completion_tokens;
            row["cached_tokens"]     = e.cached_tokens;
            row["last_used_ms_ago"]  = now_ms_since(e.at);
            per_agent[e.agent] += s.second;
        }
        slots.push_back(std::move(row));
    }
    out["ok"]        = true;
    out["capacity"]  = m.capacity;
    out["kv_tokens"] = m.total;
    out["slots"]     = std::move(slots);
    out["agents"]    = per_agent;   // agent -> cells in the slots it last used
    return out;
}

}  // namespace

void note(int port, int slot, const std::string& agent,
          long prompt_tokens, long completion_tokens, long cached_tokens) {
    if (slot < 0) return;
    std::lock_guard<std::mutex> lk(g_mu);
    g_ledger[{port, slot}] = Entry{agent, prompt_tokens, completion_tokens, cached_tokens,
                                   std::chrono::steady_clock::now()};
}

SlotMetrics parse_metrics(const std::string& body) {
    SlotMetrics m;
    std::istringstream in(body);
    std::string line;
    static const std::string kSlot = "llamacpp:kv_cache_slot_tokens{slot=\"";
    while (std::getline(in, line)) {
        if (line.empty() || line[0] == '#') continue;
        try {
            if (line.compare(0, kSlot.size(), kSlot) == 0) {
                const size_t q = line.find('"', kSlot.size());
                const size_t sp = line.find(' ', q);
                if (q == std::string::npos || sp == std::string::npos) continue;
                m.slots[std::stoi(line.substr(kSlot.size(), q - kSlot.size()))] =
                    static_cast<long>(std::stod(line.substr(sp + 1)));
                m.ok = true;
            } else if (line.rfind("llamacpp:kv_cache_capacity ", 0) == 0) {
                m.capacity = static_cast<long>(std::stod(line.substr(line.find(' ') + 1)));
            } else if (line.rfind("llamacpp:kv_cache_tokens ", 0) == 0) {
                m.total = static_cast<long>(std::stod(line.substr(line.find(' ') + 1)));
            }
        } catch (const std::exception& e) {
            std::cerr << "⚠️  [kv/slots] unparseable metric line '" << line << "': "
                      << e.what() << std::endl;
        }
    }
    return m;
}

json snapshot(const std::vector<Agent>& agents) {
    std::map<int, std::vector<std::string>> ports;
    for (const auto& a : agents)
        if (a.engine == "llama") ports[a.port].push_back(a.name);

    std::vector<std::future<json>> futs;
    for (const auto& p : ports) {
        const int port = p.first;
        const auto names = p.second;
        futs.push_back(std::async(std::launch::async,
            [port, names]() { return query_port(port, names); }));
    }
    json arr = json::array();
    for (auto& f : futs) {
        try { arr.push_back(f.get()); }
        catch (const std::exception& e) {
            std::cerr << "❌ [kv/slots] worker failed: " << e.what() << std::endl;
        }
    }
    return arr;
}

void register_routes(httplib::Server& svr, const std::vector<Agent>& agents) {
    svr.Get("/api/kv/slots", [&agents](const httplib::Request&, httplib::Response& res) {
        res.set_content(snapshot(agents).dump(), "application/json");
    });
}

}  // namespace kv_slots
