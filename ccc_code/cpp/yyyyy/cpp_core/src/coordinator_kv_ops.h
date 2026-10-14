#pragma once

#include "agent.h"
#include "json.hpp"

#include <map>
#include <string>
#include <vector>

namespace coordinator_kv_ops {

// Slot counts come from each server's /props total_slots; port_slots (agents per
// port) is only the fallback when /props is unreadable.
// port_engines lets a caller flag which ports are vLLM (engine=="vllm") so they
// are cleared via POST /reset_prefix_cache instead of llama's per-slot erase.
// Ports absent from the map default to the llama slot-erase path (safe).
std::map<int, std::string> clear_kv_on_ports(
    const std::map<int, int>& port_slots,
    const std::map<int, std::string>& port_engines = {});
nlohmann::json evict_slots_on_ports(const std::map<int, int>& port_slots);

std::map<int, int> agent_port_slots(const std::vector<Agent>& agents);

// port -> engine ("llama" | "mlx" | "vllm" | "docker"), for backend-aware clears.
std::map<int, std::string> agent_port_engines(const std::vector<Agent>& agents);

}  // namespace coordinator_kv_ops
