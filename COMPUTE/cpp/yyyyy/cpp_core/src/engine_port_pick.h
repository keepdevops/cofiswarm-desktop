#pragma once
// Auto-assignment of engine ports, used by proxy_configure_build_port_groups.
//
// Engines get ports from the dynamic range in stack-defaults.json
// (dynamicPorts, 8080-8099 by default), never one a stack service binds
// (stack_ports::named_ports). The RAG embedding server's port sits inside that
// range: before the range was bounded and the port named, an engine could be
// handed 8090 whenever the embedder was not yet listening, and `brewctl up`
// then sent every embedding request to a chat model.
#include "proxy_configure_ports_assign.h"
#include "stack_ports.h"

#include <iostream>
#include <set>
#include <string>

namespace engine_port_pick {

// Next free engine port at or after `next`, reserving it in `taken`, or -1 when
// the range is used up. `available` is injected by tests (bind probe in prod).
template <typename Available>
int next_free(int& next, std::set<int>& taken, const std::set<int>& named,
              Available available) {
    while (next <= stack_ports::kDynamicPortLast
           && (taken.count(next) || named.count(next) || !available(next)))
        ++next;
    if (next > stack_ports::kDynamicPortLast) return -1;
    // Reserve it: nothing listens on it yet, so a later agent's affinity would
    // otherwise see it free and put a second model on the same port.
    taken.insert(next);
    return next++;
}

inline int next_free(int& next, std::set<int>& taken, const std::set<int>& named) {
    return next_free(next, taken, named, ports_assign::is_port_available);
}

// Logs the `[Configure] REJECTED:` line and returns the message for the body.
inline std::string rejected(const std::string& msg) {
    std::cerr << "[Configure] REJECTED: " << msg << std::endl;
    return msg;
}

inline std::string exhausted_message(const std::string& agent) {
    return "No free engine port in " + stack_ports::dynamic_range_text() + " for agent '"
         + agent + "': every port there is pinned by another agent, in use, or a stack"
           " service's port. Stop what holds them, or pin this agent to a free port"
           " outside the range.";
}

inline std::string reserved_pin_message(const std::string& agent, int port) {
    return "Agent '" + agent + "' pins port " + std::to_string(port)
         + ", which a stack service uses (UI, proxy, orchestrate sidecar, coordinator,"
           " RAG ingest or RAG embedding server). Pin another port, or remove the pin.";
}

}  // namespace engine_port_pick
