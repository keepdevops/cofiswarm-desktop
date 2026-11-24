#pragma once

#include "proxy_configure_internal.h"
#include "proxy_memory_budget.h"

#include "json.hpp"

#include <map>
#include <string>
#include <vector>

/**
 * Size every llama group's context (-c) and prompt cache (--cache-ram) from
 * machine memory; see proxy_memory_budget.h. Call on the WHOLE roster before
 * the diff, so all groups share one budget and a changed plan respawns.
 * MATRIX_MEMORY_BUDGET=off skips it. log=false is for the diff, which re-plans
 * the running roster to compare like with like and must not repeat the log.
 *
 * Returns "" when the roster can be served, else a refusal message: on a Mac
 * whose GPU limit is known, the model weights alone exceed it. Configure
 * rejects with it before spawning anything; the diff ignores it.
 *
 * budget, when given, receives memory_budget::report() of the plan it applied
 * (the plan endpoint shows it); left untouched when no plan was made.
 * groups_out / pools_out, when given, receive the inputs of that plan so
 * auto-tune can run against the same numbers without reading the disk again.
 */
std::string proxy_apply_memory_budget(std::map<int, PortGroup>& pgs, bool log = true,
                                      nlohmann::json* budget = nullptr,
                                      std::vector<memory_budget::Group>* groups_out = nullptr,
                                      std::map<std::string, memory_budget::Pool>* pools_out = nullptr);
