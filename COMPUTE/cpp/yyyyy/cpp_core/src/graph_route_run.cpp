#include "graph_route_run.h"
#include "agent_stream.h"
#include "modes/router_classifier.h"

#include <iostream>
#include <unordered_map>

namespace graph_route {

Gate begin(const Config& rc, bool cyclic, bool router_known,
           const std::vector<std::string>& successors) {
    Gate g;
    if (!rc.select) return g;
    std::string why;
    if (cyclic) why = "routing is not supported on a cyclic graph";
    else if (!router_known) why = "the router node is not in the roster";
    else if (successors.empty()) why = "the router node has no candidates";
    if (why.empty()) { g.classify = true; return g; }
    g.blocked = true;
    g.blocked_sel.fallback = true;
    g.blocked_sel.reason = why;
    g.blocked_sel.selected = successors;
    return g;
}

void announce(const std::string& router, const Selection& sel,
              const std::function<void(const std::string&, const std::string&)>& emit,
              nlohmann::json* meta) {
    const nlohmann::json ev = to_json(router, sel);
    emit("route", ev.dump());
    if (meta) *meta = ev;
    if (!sel.fallback) {
        std::cerr << "🧭 [graph] router " << router << " selected " << ev["selected"].dump()
                  << ", skipped " << ev["skipped"].dump() << std::endl;
        return;
    }
    std::string clip = sel.raw;
    if (clip.size() > 200) clip.resize(200);
    for (char& c : clip) if (c == '\n' || c == '\r') c = ' ';
    std::cerr << "⚠️  [graph] router " << router
              << " FELL BACK to running all candidates: " << sel.reason;
    if (!clip.empty()) std::cerr << " reply: " << clip;
    std::cerr << std::endl;
}

Selection classify(const Agent& router,
                   const std::vector<std::string>& successors,
                   const std::vector<Agent>& agents,
                   const std::string& user_prompt,
                   int max_select,
                   std::atomic<bool>* cancel) {
    std::unordered_map<std::string, const Agent*> by_name;
    for (const auto& a : agents) by_name[a.name] = &a;
    const auto prompt = router_classifier::build_classifier_prompt(
        successors, by_name, agents, user_prompt, max_select, "standard");
    std::string raw, error;
    try {
        agent_stream::stream_agent(router, prompt.system, prompt.user,
                                   [&raw](const std::string& delta) { raw += delta; }, cancel);
    } catch (const std::exception& e) {
        error = e.what();
        if (error.empty()) error = "unknown error";
        std::cerr << "❌ [graph] router " << router.name << " classifier failed: " << error << std::endl;
    }
    return resolve(router.name, successors, raw, error, max_select);
}

}  // namespace graph_route
