#pragma once
// Incremental-configure diff: compare the requested port-groups against the
// servers currently running (reconstructed from the active config) so a
// configure only kills+respawns the groups that actually changed, instead of
// blanket-killing every inference server and reloading every model.

#include "proxy_configure_internal.h"
#include "json.hpp"

#include <map>
#include <string>
#include <vector>

// port -> "backend|model" affinity, so build_port_groups can keep an unchanged
// group on the port it already runs on (a prerequisite for the diff to detect
// "unchanged" — otherwise auto-assigned ports flip-flop and nothing matches).
std::map<std::string, int> proxy_configure_active_model_ports(const std::string& proj);

// Reconstruct the port-groups the live swarm is running, by re-running the
// port-group builder over the persisted active config. Empty if none/parse fail.
std::map<int, PortGroup> proxy_configure_active_port_groups(const std::string& proj);

struct ConfigureDiff {
    std::vector<int> to_kill;          // ports whose server must be stopped (changed or removed)
    std::map<int, PortGroup> to_spawn; // groups that must be (re)started
    std::vector<int> unchanged;        // ports left running untouched
};

// Deep-compare the requested agent roster against the persisted active roster
// (order-insensitive by name; the write-time-derived `max_concurrency` is
// ignored). False when anything a user could edit differs — including the
// coordinator-only fields (system_prompt, max_tokens, …) that the coarse
// {backend,model,names} signature misses. Used to decide the truly-nothing-
// changed fast path; a false here still routes through the incremental diff.
bool proxy_configure_roster_unchanged(const nlohmann::json& want_agents,
                                      const std::string& proj);

// Diff requested `want` against the live servers. A want-port is "unchanged"
// only if a live server on that port has an identical spawn signature (a larger
// --cache-ram share alone does not count: proxy_configure_can_keep) AND is
// currently answering health checks; otherwise it is respawned (and its old
// server, if any, killed first). Live ports absent from `want` are killed.
ConfigureDiff proxy_configure_compute_diff(const std::map<int, PortGroup>& want,
                                           const std::string& proj);
