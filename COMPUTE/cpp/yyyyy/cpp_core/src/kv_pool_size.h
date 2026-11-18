#pragma once
// Size of the KV pool an agent's requests draw on, for kv_pool::Lease.

#include "agent.h"

namespace kv_pool {

/// The agent's kv_token_budget when set; otherwise, for a llama engine, the
/// server's pool from /props (cached for 30 s). 0 = unknown, no gate.
int pool_tokens(const Agent& agent);

}  // namespace kv_pool
