#pragma once
// KV cache per server, per slot, per agent (GET /api/kv/slots).
//
// Slots are not tied to agents: several agents share one llama-server and each
// request takes whichever slot is free. So the two halves come from different
// places and are joined here:
//   * what each slot HOLDS: llamacpp:kv_cache_slot_tokens{slot="N"}, the cells
//     that slot's sequence occupies (ccc_scripts/llama-patches/
//     kv-cache-metrics.patch), read live;
//   * WHO put it there: the id_slot the same patch adds to chat responses,
//     recorded by agent_client_http with that request's token counts.
// A slot keeps its agent's cache for prefix reuse until another request takes
// it or llama-server moves it to the RAM prompt cache (then it holds 0 cells
// and still names the agent that last used it).

#include "agent.h"
#include "httplib.h"
#include "json.hpp"

#include <map>
#include <string>
#include <vector>

namespace kv_slots {

/**
 * Log PORT's probe result only when it changes: ERROR, or "" once it answers
 * again. Thread-safe; snapshot() probes ports concurrently.
 */
void report_port(int port, const std::string& error);

/** Record that AGENT's request was served by SLOT on PORT. */
void note(int port, int slot, const std::string& agent,
          long prompt_tokens, long completion_tokens, long cached_tokens);

struct SlotMetrics {
    bool   ok = false;            // the patched per-slot series was present
    long   capacity = -1;         // llamacpp:kv_cache_capacity (whole pool)
    long   total = -1;            // llamacpp:kv_cache_tokens
    std::map<int, long> slots;    // slot id -> cells held
    std::map<int, long> slot_bytes;  // slot id -> bytes held (exact, any cache type)
};

/** Parse a llama-server /metrics body. Pure; no I/O. */
SlotMetrics parse_metrics(const std::string& body);

/**
 * MLX server on PORT (GET /kv from COMPUTE/backends/mlx_lm_metrics_server.py):
 * allocator memory and each cached session, matched to an agent on that port
 * by its system prompt. Defined in kv_slots_mlx.cpp.
 */
nlohmann::json query_mlx_port(int port, const std::vector<const Agent*>& agents);

/** One entry per llama / MLX port: capacity, per-slot or per-session KV, per-agent sums. */
nlohmann::json snapshot(const std::vector<Agent>& agents);

void register_routes(httplib::Server& svr, const std::vector<Agent>& agents);

}  // namespace kv_slots
