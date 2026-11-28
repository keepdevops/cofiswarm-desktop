#pragma once
// Routing for a drawn graph (preset "route": "select"). The router node does not
// answer the request: it classifies over its forward successors, and only the ones
// it picks run, with whatever sits downstream of them. Pure logic, no httplib, so it
// is tested without a coordinator. The classifier call itself is graph_route_run.h.
//
// When the classifier picks no valid successor, every successor runs and the
// selection says so (fallback + reason): a router that fails must not silently
// drop the work.

#include "json.hpp"

#include <map>
#include <set>
#include <string>
#include <vector>

namespace graph_route {

constexpr int kDefaultMaxSelect = 3;  // the built-in router's default

struct Config {
    bool select = false;       // route == "select" and a router is named
    std::string router;
    int max_select = kDefaultMaxSelect;
};

// From a graph mode's executor config (the preset's route / router / max_select).
Config config_from(const nlohmann::json& cfg);

struct Selection {
    std::vector<std::string> selected;  // runs, in the order the classifier named them
    std::vector<std::string> skipped;   // nodes that do not run, in `order`
    bool fallback = false;              // the classifier chose nothing usable: all run
    std::string reason;                 // why, when fallback
    std::string raw;                    // classifier text; logged on fallback, never sent
};

// A stop during the classifier is not a failed pick: the caller must not announce it.
enum class AfterClassify { Announce, Stopped };

// Turn the classifier's raw reply (or the error that stopped it) into a selection.
Selection resolve(const std::string& router,
                  const std::vector<std::string>& successors,
                  const std::string& raw,
                  const std::string& call_error,
                  int max_select);

// Every node that does not run: the unselected successors, plus any node whose
// predecessors were all skipped. `order` is topological, so one pass is enough.
// The router itself is never in the set.
std::set<std::string> skipped_nodes(
    const std::vector<std::string>& order,
    const std::map<std::string, std::vector<std::string>>& preds,
    const std::string& router,
    const std::vector<std::string>& unselected);

// Cancelled: Stopped, and `sel` stays as the classifier returned it.
// Otherwise Announce, and `skipped` is every node that will not run, in `order`
// (direct successors plus nodes whose predecessors were all skipped).
AfterClassify take(bool cancelled,
                   Selection& sel,
                   const std::vector<std::string>& order,
                   const std::map<std::string, std::vector<std::string>>& preds,
                   const std::string& router);

// The `route` SSE event and the history entry's _meta.route: {router, selected,
// skipped, fallback, reason?}. `raw` is not included.
nlohmann::json to_json(const std::string& router, const Selection& s);

}  // namespace graph_route
