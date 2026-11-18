#include "pressure_snapshot_llama.h"
#include "pressure_snapshot_llama_parse.h"
#include "http_client_pool.h"

#include <iostream>
#include <map>
#include <mutex>

namespace {

struct CachedProps {
    long n_ctx = 0;
    int total_slots = 0;
};

std::mutex g_props_mu;
std::map<int, CachedProps> g_props;
HttpClientPool g_probe_pool(4);

bool take_cached_props(int port, long& n_ctx, int& total_slots) {
    std::lock_guard<std::mutex> lk(g_props_mu);
    auto it = g_props.find(port);
    if (it == g_props.end() || it->second.n_ctx <= 0) return false;
    n_ctx = it->second.n_ctx;
    total_slots = it->second.total_slots;
    return true;
}

void store_cached_props(int port, long n_ctx, int total_slots) {
    if (n_ctx <= 0) return;
    std::lock_guard<std::mutex> lk(g_props_mu);
    g_props[port] = CachedProps{n_ctx, total_slots};
}

void drop_cached_props(int port) {
    std::lock_guard<std::mutex> lk(g_props_mu);
    g_props.erase(port);
}

}  // namespace

json pressure_query_llama_port(const PortInfo& info) {
    json out = {
        {"port", info.port}, {"names", info.names}, {"backend", "llama"},
        {"ok", false}, {"usage", nullptr},
        {"kv_used", nullptr}, {"kv_total", nullptr},
        {"slots_busy", 0}, {"slots_total", 0},
    };

    auto cli = g_probe_pool.checkout(info.port, 3);
    bool reuse = true;

    long n_ctx = 0;
    int total_slots = 0;

    if (!take_cached_props(info.port, n_ctx, total_slots)) {
        if (auto r = cli->Get("/props"); r && r->status == 200) {
            try {
                auto j = json::parse(r->body);
                total_slots = j.value("total_slots", 0);
                if (j.contains("default_generation_settings") &&
                    j["default_generation_settings"].is_object()) {
                    n_ctx = j["default_generation_settings"].value("n_ctx", 0);
                }
                if (n_ctx == 0) n_ctx = j.value("n_ctx", 0);
                store_cached_props(info.port, n_ctx, total_slots);
            } catch (const std::exception& e) {
                std::cerr << "⚠️  [pressure:" << info.port << "] /props parse: " << e.what() << std::endl;
            }
        } else if (!r) {
            reuse = false;
        }
    }

    SlotsResult sr;
    if (auto r = cli->Get("/slots"); r && r->status == 200)
        sr = parse_slots_response(r->body, info.port);
    else if (!r)
        reuse = false;
    if (sr.slot_count > 0) total_slots = sr.slot_count;

    MetricsResult mr;
    bool metrics_ok = false;
    if (auto r = cli->Get("/metrics"); r && r->status == 200) {
        metrics_ok = true;
        mr = parse_metrics_response(r->body, out);
        if (!sr.slots_ok && mr.busy_override >= 0) sr.busy = mr.busy_override;
    } else if (!r) {
        reuse = false;
    }

    if (!sr.slots_ok && !metrics_ok) drop_cached_props(info.port);
    if (reuse) g_probe_pool.checkin(info.port, std::move(cli));

    double tp = out.value("tokens_predicted_total", -1.0);
    double nd = out.value("n_decode_total", -1.0);
    if (tp > 0 && nd > 0) {
        double tokens_per_decode = tp / nd;
        out["tokens_per_decode"] = tokens_per_decode;
        if (info.draft_max > 0 && !out.contains("draft_acceptance_rate")) {
            double eff = (tokens_per_decode - 1.0) / static_cast<double>(info.draft_max);
            if (eff < 0.0) eff = 0.0;
            if (eff > 1.0) eff = 1.0;
            out["draft_efficiency"] = eff;
        }
    }

    // Every llama-server we spawn has a unified KV pool (--kv-unified, see
    // proxy_configure_spawn_args.h), and then /props reports each slot's n_ctx
    // as the WHOLE pool — measured on build 9754: -c 2048 --parallel 2 gives
    // n_ctx 2048 per slot, vs 1024 without the flag. n_ctx * slots would
    // overstate capacity by the slot count and read usage that much too low.
    long kv_total = n_ctx;
    long kv_used  = sr.kv_used;

    // The patched llama-server (ccc_scripts/llama-patches/kv-cache-metrics.patch)
    // reports the cells actually held in the pool, so it wins whenever present.
    // The /slots estimate below is prompt + n_decoded per slot: it counts each
    // generated token twice, keeps counting a slot whose cache was moved to the
    // RAM prompt cache, and keeps a failed request's prompt. Measured on build
    // 9754, 4 slots: metric within 1 token of each request's own count; /slots
    // over by exactly the generated tokens (6396 vs 5200 at 4 x 300).
    double usage = -1.0;
    if (mr.metric_tokens >= 0 && mr.metric_ratio >= 0) {
        kv_used = mr.metric_tokens;
        usage   = mr.metric_ratio;
    } else if (sr.slots_ok && kv_total > 0) {
        usage = static_cast<double>(kv_used) / static_cast<double>(kv_total);
    } else if (mr.metric_ratio >= 0) {
        usage = mr.metric_ratio;
        if (kv_total > 0 && mr.metric_tokens < 0)
            kv_used = static_cast<long>(mr.metric_ratio * kv_total);
    }

    if (sr.slots_ok && total_slots > 0 && !sr.kv_field_seen && mr.metric_ratio < 0) {
        double busy_ratio = static_cast<double>(sr.busy) / static_cast<double>(total_slots);
        if (busy_ratio > usage) usage = busy_ratio;
    }

    if (usage >= 0) {
        out["ok"]          = true;
        out["usage"]       = usage;
        out["kv_used"]     = kv_used;
        out["kv_total"]    = kv_total;
        out["slots_busy"]  = sr.busy;
        out["slots_total"] = total_slots;
    } else {
        out["error"] = "no /slots and no /metrics available; restart llama-server with --metrics --slots";
    }
    return out;
}
