#pragma once

#include "proxy_configure_internal.h"

#include <map>

/**
 * Size every llama group's context (-c) and prompt cache (--cache-ram) from
 * machine memory; see proxy_memory_budget.h. Call on the WHOLE roster before
 * the diff, so all groups share one budget and a changed plan respawns.
 * MATRIX_MEMORY_BUDGET=off skips it. log=false is for the diff, which re-plans
 * the running roster to compare like with like and must not repeat the log.
 */
void proxy_apply_memory_budget(std::map<int, PortGroup>& pgs, bool log = true);
