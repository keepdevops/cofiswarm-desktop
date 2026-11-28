#include "graph_route.h"
#include "modes/router_selected_parse.h"

#include <algorithm>
#include <cctype>
#include <unordered_set>

namespace graph_route {

Config config_from(const nlohmann::json& cfg) {
    Config c;
    if (!cfg.is_object() || !cfg.contains("route") || !cfg["route"].is_string()
        || cfg["route"].get<std::string>() != "select") return c;
    if (!cfg.contains("router") || !cfg["router"].is_string()
        || cfg["router"].get<std::string>().empty()) return c;
    c.select = true;
    c.router = cfg["router"].get<std::string>();
    if (cfg.contains("max_select") && cfg["max_select"].is_number_integer()
        && cfg["max_select"].get<long long>() > 0)
        c.max_select = static_cast<int>(
            std::min<long long>(cfg["max_select"].get<long long>(), 1000));
    return c;
}

namespace {
bool blank(const std::string& s) {
    return std::all_of(s.begin(), s.end(), [](unsigned char c) { return std::isspace(c) != 0; });
}
Selection everything(const std::vector<std::string>& successors, const std::string& why) {
    Selection s;
    s.selected = successors;
    s.fallback = true;
    s.reason = why;
    return s;
}
}  // namespace

Selection resolve(const std::string& router,
                  const std::vector<std::string>& successors,
                  const std::string& raw,
                  const std::string& call_error,
                  int max_select) {
    auto done = [&](Selection s) { s.raw = raw; return s; };
    if (!call_error.empty())
        return done(everything(successors, "the router call failed: " + call_error));
    if (blank(raw)) return done(everything(successors, "the router replied with nothing"));
    if (raw.find("SELECTED:") == std::string::npos)
        return done(everything(successors, "the router gave no SELECTED line"));
    const std::unordered_set<std::string> valid(successors.begin(), successors.end());
    std::vector<std::string> picked = parse_router_selected_agents(raw, max_select, valid, router);
    Selection s;
    for (const auto& n : picked)
        if (std::find(s.selected.begin(), s.selected.end(), n) == s.selected.end())
            s.selected.push_back(n);
    if (s.selected.empty())
        return done(everything(successors, "the router named no candidate this graph can run"));
    for (const auto& n : successors)
        if (std::find(s.selected.begin(), s.selected.end(), n) == s.selected.end())
            s.skipped.push_back(n);
    return done(std::move(s));
}

AfterClassify take(bool cancelled,
                   Selection& sel,
                   const std::vector<std::string>& order,
                   const std::map<std::string, std::vector<std::string>>& preds,
                   const std::string& router) {
    if (cancelled) return AfterClassify::Stopped;
    if (sel.fallback) return AfterClassify::Announce;
    const auto full = skipped_nodes(order, preds, router, sel.skipped);
    sel.skipped.clear();
    for (const auto& n : order)
        if (full.count(n)) sel.skipped.push_back(n);
    return AfterClassify::Announce;
}

std::set<std::string> skipped_nodes(
    const std::vector<std::string>& order,
    const std::map<std::string, std::vector<std::string>>& preds,
    const std::string& router,
    const std::vector<std::string>& unselected) {
    std::set<std::string> skipped(unselected.begin(), unselected.end());
    skipped.erase(router);
    const std::set<std::string> direct = skipped;
    for (const auto& n : order) {
        if (n == router || direct.count(n)) continue;
        const auto it = preds.find(n);
        if (it == preds.end() || it->second.empty()) continue;
        const bool all_skipped = std::all_of(it->second.begin(), it->second.end(),
            [&](const std::string& p) { return skipped.count(p) > 0; });
        if (all_skipped) skipped.insert(n);
    }
    return skipped;
}

nlohmann::json to_json(const std::string& router, const Selection& s) {
    nlohmann::json j = {{"router", router}, {"selected", s.selected},
                        {"skipped", s.skipped}, {"fallback", s.fallback}};
    if (s.fallback) j["reason"] = s.reason;
    return j;
}

}  // namespace graph_route
