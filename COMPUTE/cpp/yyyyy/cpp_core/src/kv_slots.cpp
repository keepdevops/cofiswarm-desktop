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

// Last error logged per port ("" = reachable). The UI polls /api/kv/slots every
// few seconds, and before Launch no roster port answers, so logging each failed
// probe flooded the console. Only changes of state are logged.
std::mutex g_state_mu;
std::map<int, std::string> g_port_state;

long now_ms_since(std::chrono::steady_clock::time_point t) {
    return static_cast<long>(std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - t).count());
}

json query_port(int port, const std::vector<std::string>& names) {
    json out = {{"port", port}, {"backend", "llama"}, {"names", names}, {"ok", false}};
    httplib::Client cli("127.0.0.1", port);
    cli.set_connection_timeout(2);
    cli.set_read_timeout(3);
    auto r = cli.Get("/metrics");
    if (!r || r->status != 200) {
        out["error"] = r ? "/metrics returned HTTP " + std::to_string(r->status)
                         : std::string("llama-server unreachable");
        report_port(port, out["error"].get<std::string>());
        return out;
    }
    report_port(port, "");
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
    std::map<std::string, long> per_agent, per_agent_bytes;
    long total_bytes = 0;
    for (const auto& s : m.slots) {
        json row = {{"slot", s.first}, {"kv_tokens", s.second}, {"agent", nullptr}};
        if (m.capacity > 0) row["share"] = static_cast<double>(s.second) / m.capacity;
        auto b = m.slot_bytes.find(s.first);
        const long bytes = (b != m.slot_bytes.end() && s.second > 0) ? b->second : 0;
        if (b != m.slot_bytes.end()) row["kv_bytes"] = bytes;
        total_bytes += bytes;
        auto it = by_slot.find(s.first);
        if (it != by_slot.end()) {
            const Entry& e = it->second;
            row["agent"]             = e.agent;
            row["prompt_tokens"]     = e.prompt_tokens;
            row["completion_tokens"] = e.completion_tokens;
            row["cached_tokens"]     = e.cached_tokens;
            row["last_used_ms_ago"]  = now_ms_since(e.at);
            per_agent[e.agent] += s.second;
            per_agent_bytes[e.agent] += bytes;
        }
        slots.push_back(std::move(row));
    }
    out["ok"]        = true;
    out["capacity"]  = m.capacity;
    out["kv_tokens"] = m.total;
    out["slots"]     = std::move(slots);
    out["agents"]    = per_agent;   // agent -> cells in the slots it last used
    if (!m.slot_bytes.empty()) {
        out["kv_bytes"]    = total_bytes;
        out["agent_bytes"] = per_agent_bytes;
    }
    return out;
}

}  // namespace

void report_port(int port, const std::string& error) {
    std::lock_guard<std::mutex> lk(g_state_mu);
    auto it = g_port_state.find(port);
    const bool seen = it != g_port_state.end();
    if (seen && it->second == error) return;
    if (!error.empty()) {
        std::cerr << "⚠️  [kv/slots:" << port << "] " << error
                  << " (logged once until it changes)" << std::endl;
    } else if (seen) {
        std::cerr << "✅ [kv/slots:" << port << "] reachable again" << std::endl;
    }
    g_port_state[port] = error;
}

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
    static const std::string kBytes = "llamacpp:kv_cache_slot_bytes{slot=\"";
    auto labelled = [&line](const std::string& prefix, std::map<int, long>& into) {
        const size_t q = line.find('"', prefix.size());
        const size_t sp = line.find(' ', q);
        if (q == std::string::npos || sp == std::string::npos) return false;
        into[std::stoi(line.substr(prefix.size(), q - prefix.size()))] =
            static_cast<long>(std::stod(line.substr(sp + 1)));
        return true;
    };
    while (std::getline(in, line)) {
        if (line.empty() || line[0] == '#') continue;
        try {
            if (line.compare(0, kSlot.size(), kSlot) == 0) {
                if (labelled(kSlot, m.slots)) m.ok = true;
            } else if (line.compare(0, kBytes.size(), kBytes) == 0) {
                labelled(kBytes, m.slot_bytes);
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
    std::map<int, std::vector<const Agent*>> mlx_ports;
    for (const auto& a : agents) {
        if (a.engine == "llama") ports[a.port].push_back(a.name);
        else if (a.engine == "mlx") mlx_ports[a.port].push_back(&a);
    }

    std::vector<std::future<json>> futs;
    for (const auto& p : ports) {
        const int port = p.first;
        const auto names = p.second;
        futs.push_back(std::async(std::launch::async,
            [port, names]() { return query_port(port, names); }));
    }
    for (const auto& p : mlx_ports) {
        const int port = p.first;
        const auto members = p.second;
        futs.push_back(std::async(std::launch::async,
            [port, members]() { return query_mlx_port(port, members); }));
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
