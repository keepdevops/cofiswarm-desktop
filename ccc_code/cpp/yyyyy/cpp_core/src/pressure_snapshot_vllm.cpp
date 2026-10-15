#include "pressure_snapshot_llama.h"
#include "pressure_snapshot_llama_parse.h"  // reuse inline pressure_parse_metric()
#include "http_client_pool.h"

// Query a vLLM (OpenAI-compatible) server's Prometheus /metrics endpoint and
// map it into the same per-port shape the Workspace Agents tab consumes. vLLM
// reports KV usage as `vllm:gpu_cache_usage_perc` (0..1 fraction of GPU KV
// blocks in use) rather than llama's /slots — so this is a distinct code path.
nlohmann::json pressure_query_vllm_port(const PortInfo& info) {
    json out = {
        {"port", info.port}, {"names", info.names}, {"backend", "vllm"},
        {"ok", false}, {"usage", nullptr},
        {"kv_used", nullptr}, {"kv_total", nullptr},
        {"slots_busy", 0}, {"slots_total", 0},
    };

    static HttpClientPool pool(4);
    auto cli = pool.checkout(info.port, 3);

    auto r = cli->Get("/metrics");
    if (!r || r->status != 200) {
        out["error"] = "vLLM /metrics unavailable; is the server up on this port?";
        if (r) pool.checkin(info.port, std::move(cli));
        return out;
    }
    pool.checkin(info.port, std::move(cli));

    // Fraction of GPU KV-cache blocks currently allocated (0..1).
    double usage = pressure_parse_metric(r->body, "vllm:gpu_cache_usage_perc");
    if (usage < 0) {
        out["error"] = "vllm:gpu_cache_usage_perc not found in /metrics";
        return out;
    }

    double running = pressure_parse_metric(r->body, "vllm:num_requests_running");
    double waiting = pressure_parse_metric(r->body, "vllm:num_requests_waiting");

    out["ok"]    = true;
    out["usage"] = usage;
    if (running >= 0) out["slots_busy"] = static_cast<int>(running);
    if (waiting >= 0) out["requests_waiting"] = static_cast<int>(waiting);
    return out;
}
