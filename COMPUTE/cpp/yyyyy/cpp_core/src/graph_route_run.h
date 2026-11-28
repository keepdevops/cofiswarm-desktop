#pragma once
// The classifier call for a routed graph (see graph_route.h for the selection logic).
#include "agent.h"
#include "graph_route.h"

#include <atomic>
#include <functional>
#include <string>
#include <vector>

namespace graph_route {

// select cannot be applied (blocked) or the caller should classify (classify).
// Both false means this graph is not routed.
struct Gate {
    bool classify = false;
    bool blocked = false;
    Selection blocked_sel;
};

// Pre-check before any node runs. A blocked gate already holds the fallback
// selection the caller announces, then runs every node.
Gate begin(const Config& rc, bool cyclic, bool router_known,
           const std::vector<std::string>& successors);

// Ask the router node's engine which of `successors` should run, with the same
// classifier prompt the built-in router builds (the node's own system prompt is not
// used). Never throws: a failed call is a fallback selection carrying the error.
Selection classify(const Agent& router,
                   const std::vector<std::string>& successors,
                   const std::vector<Agent>& agents,
                   const std::string& user_prompt,
                   int max_select,
                   std::atomic<bool>* cancel);

// Log the selection and emit the `route` event. A fallback also logs the
// classifier's reply, clipped to 200 characters. `meta` receives the same object.
void announce(const std::string& router, const Selection& sel,
              const std::function<void(const std::string&, const std::string&)>& emit,
              nlohmann::json* meta);

}  // namespace graph_route
