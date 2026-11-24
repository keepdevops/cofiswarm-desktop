#pragma once
// Auto-tune a roster against the same memory budget /api/configure uses.
// Pure: agents + groups + pools + scanned models in, a tuned map out. No I/O.

#include "json.hpp"
#include "proxy_memory_budget.h"

#include <map>
#include <string>
#include <vector>

namespace autotune {

inline constexpr int kMinContext = 1024;
inline constexpr int kCtxStep = 256;
inline constexpr int kFillCap = 16384;
inline constexpr int kDefaultCtxCap = 65536;

// mode is "fit" (lower context, then smaller models, until band is low) or
// "fill" (give agents with no context the largest window that stays low).
//
// {tuned: {<id>: {context?: int, model?: string}}, landing_gb, band, reason}
// reason is "" or "already within budget" | "no smaller model" |
// "no agents left in the plan" | "map not in yet".
nlohmann::json propose(const nlohmann::json& agents,
                       const std::vector<memory_budget::Group>& groups,
                       const std::map<std::string, memory_budget::Pool>& pools,
                       const nlohmann::json& models,
                       const std::string& mode);

}  // namespace autotune
