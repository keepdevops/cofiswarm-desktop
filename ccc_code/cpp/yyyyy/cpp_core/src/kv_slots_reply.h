#pragma once
// Which llama-server slot served a reply. The patched server
// (ccc_scripts/llama-patches/kv-cache-metrics.patch) adds "id_slot" to a whole
// reply and to the last frame of a streamed one. Shared by both clients so a
// streamed run names its slot in Live Statistics as well.

#include "agent.h"
#include "json.hpp"
#include "kv_slots.h"  // so callers of reply_slot can kv_slots::note it

namespace kv_slots {

/** The slot id in REPLY (a reply or a final stream frame), or -1 if it has none. */
inline int reply_slot(const Agent& agent, const nlohmann::json& reply) {
    if (agent.engine != "llama" || !reply.is_object()) return -1;
    auto it = reply.find("id_slot");
    if (it == reply.end() || !it->is_number_integer()) return -1;
    const int slot = it->get<int>();
    return slot >= 0 ? slot : -1;
}

}  // namespace kv_slots
