#include "pressure_snapshot_llama.h"
#include "pressure_snapshot_llama_parse.h"  // reuse inline pressure_parse_metric()
#include "http_client_pool.h"
#include <cmath>

// Query a vLLM (OpenAI-compatible) server's Prometheus /metrics endpoint and
// map it into the same per-port shape the Workspace Agents tab consumes.
//
// Metric names verified against a live vLLM 0.27.1 (V1 engine) — they are NOT
// stable across vLLM majors and the wrong name fails silently as "no data":
//
//   V1 (current): vllm:kv_cache_usage_perc      <- gauge, no _total suffix
//   V0 (legacy):  vllm:gpu_cache_usage_perc     <- what this file used to query
//
// This file asked only for the V0 name, so on 0.27 every lookup missed and the
// Agents tab showed nothing for a vLLM agent. Both are tried, newest first.
//
// Counters carry a _total suffix (vllm:prompt_tokens_total) while gauges do not
// (vllm:kv_cache_usage_perc); pressure_parse_metric requires the exact name —
// it only accepts ' ', '\t' or '{' after the key — so a near-miss returns -1
// rather than silently matching vllm:prompt_tokens_by_source_total.
//
// Unlike llama.cpp's metrics, every vLLM series is labelled
// ({engine="0",model_name="..."}). pressure_parse_metric already handles that.

namespace {

// Extract label="value" from the first line whose series name matches `key`.
// vLLM publishes engine configuration as LABELS on a gauge whose VALUE is
// always 1.0, so the interesting numbers are only reachable this way.
std::string parse_metric_label(const std::string& body,
                               const std::string& key,
                               const std::string& label) {
    size_t pos = 0;
    while (pos < body.size()) {
        size_t end  = body.find('\n', pos);
        std::string line = body.substr(pos, (end == std::string::npos)
                                            ? body.size() - pos : end - pos);
        pos = (end == std::string::npos) ? body.size() : end + 1;
        if (line.empty() || line[0] == '#') continue;
        if (line.compare(0, key.size(), key) != 0) continue;
        if (line.size() <= key.size() || line[key.size()] != '{') continue;
        const std::string needle = label + "=\"";
        size_t lp = line.find(needle);
        if (lp == std::string::npos) return "";
        lp += needle.size();
        size_t lend = line.find('"', lp);
        if (lend == std::string::npos) return "";
        return line.substr(lp, lend - lp);
    }
    return "";
}

double parse_label_double(const std::string& body, const std::string& key,
                          const std::string& label) {
    const std::string raw = parse_metric_label(body, key, label);
    if (raw.empty() || raw == "None") return -1.0;
    try {
        return std::stod(raw);
    } catch (const std::exception&) {
        return -1.0;  // "None"/non-numeric labels are normal, not an error
    }
}

}  // namespace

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
    const std::string body = r->body;
    pool.checkin(info.port, std::move(cli));

    // Fraction of GPU KV-cache blocks currently allocated (0..1).
    double usage = pressure_parse_metric(body, "vllm:kv_cache_usage_perc");
    if (usage < 0) usage = pressure_parse_metric(body, "vllm:gpu_cache_usage_perc");
    if (usage < 0) {
        out["error"] = "neither vllm:kv_cache_usage_perc (V1) nor "
                       "vllm:gpu_cache_usage_perc (V0) found in /metrics";
        return out;
    }
    out["ok"]    = true;
    out["usage"] = usage;

    // KV capacity in TOKENS, so the tab can show used/total the way it does for
    // llama. vLLM reports it only as a label on cache_config_info; derive from
    // num_gpu_blocks * block_size when the direct label is absent.
    double kv_total = parse_label_double(body, "vllm:cache_config_info",
                                         "kv_cache_size_tokens");
    if (kv_total < 0) {
        double blocks = parse_label_double(body, "vllm:cache_config_info", "num_gpu_blocks");
        double bsize  = parse_label_double(body, "vllm:cache_config_info", "block_size");
        if (blocks > 0 && bsize > 0) kv_total = blocks * bsize;
    }
    if (kv_total > 0) {
        out["kv_total"] = static_cast<long>(kv_total);
        out["kv_used"]  = static_cast<long>(std::llround(usage * kv_total));
    }

    double running = pressure_parse_metric(body, "vllm:num_requests_running");
    double waiting = pressure_parse_metric(body, "vllm:num_requests_waiting");
    if (running >= 0) out["slots_busy"] = static_cast<int>(running);
    if (waiting >= 0) out["requests_waiting"] = static_cast<int>(waiting);

    // Max concurrent full-length sequences the KV pool supports — the number the
    // engine prints at startup as "Maximum concurrency for N tokens per request".
    double max_conc = parse_label_double(body, "vllm:cache_config_info",
                                         "kv_cache_max_concurrency");
    if (max_conc > 0) out["slots_total"] = static_cast<int>(max_conc);

    // Token counters. These are CUMULATIVE since engine start, not rates: the
    // consumer must difference successive scrapes. llama's equivalents are the
    // same shape, so the key names match its snapshot for a shared renderer.
    double prompt_toks = pressure_parse_metric(body, "vllm:prompt_tokens_total");
    double gen_toks    = pressure_parse_metric(body, "vllm:generation_tokens_total");
    if (prompt_toks >= 0) out["prompt_tokens_total"]    = prompt_toks;
    if (gen_toks    >= 0) out["tokens_predicted_total"] = gen_toks;

    // Prefix-cache effectiveness — the reason --enable-prefix-caching is passed
    // at spawn. Hit rate is the honest measure; the raw counters ride along.
    double cached  = pressure_parse_metric(body, "vllm:prompt_tokens_cached_total");
    double hits    = pressure_parse_metric(body, "vllm:prefix_cache_hits_total");
    double queries = pressure_parse_metric(body, "vllm:prefix_cache_queries_total");
    if (cached  >= 0) out["prompt_tokens_cached_total"] = cached;
    if (hits    >= 0) out["prefix_cache_hits_total"]    = hits;
    if (queries >= 0) out["prefix_cache_queries_total"] = queries;
    if (queries > 0 && hits >= 0) out["prefix_cache_hit_rate"] = hits / queries;

    // Preemptions mean the KV pool ran dry and sequences were evicted mid-flight
    // — the clearest signal that gpu_mem_util or max-model-len is set too high.
    double preempt = pressure_parse_metric(body, "vllm:num_preemptions_total");
    if (preempt >= 0) out["num_preemptions_total"] = preempt;

    return out;
}
