#pragma once
#include "json_kind.h"
// Check and normalise a PUT /api/graphs/<name> body into the stored preset.
//
// A malformed graph is refused with the problem named. It used to be coerced:
// a list body or "nodes": "a" saved an empty graph, answered 200 and registered
// it as a selectable mode. Nodes and edges are NOT filtered against the live
// roster, because a saved graph may reference agents not spawned yet. Only
// self-loops are dropped, and they are counted so the route can log them.
#include "coordinator_graph_rounds.h"
#include "json.hpp"
#include <functional>
#include <map>
#include <set>
#include <string>
#include <vector>

namespace graph_sanitize {

struct Result {
    nlohmann::json preset = nlohmann::json::object();
    std::string error;   // first problem, empty when the graph is good
    int self_loops = 0;  // dropped edges from an agent to itself
};

inline bool absent(const nlohmann::json& j, const char* k) {
    return !j.contains(k) || j[k].is_null();
}

// One node: an object with a non-empty name; optional fields keep their types.
inline std::string check_node(const nlohmann::json& n, nlohmann::json& out) {
    if (!n.is_object()) return "must be an object";
    if (!n.contains("name") || !n["name"].is_string() || n["name"].get<std::string>().empty())
        return "needs a non-empty string 'name'";
    out = {{"name", n["name"]}};
    for (const char* k : {"model", "backend", "role", "description"}) {
        if (absent(n, k)) continue;
        if (!n[k].is_string()) return std::string("'") + k + "' must be a string";
        out[k] = n[k];
    }
    for (const char* k : {"x", "y", "context", "ctx_cap"}) {
        if (absent(n, k)) continue;
        if (!n[k].is_number()) return std::string("'") + k + "' must be a number";
        out[k] = n[k];
    }
    return "";
}

// True when the edges contain a directed cycle (self-loops are already dropped).
inline bool has_cycle(const nlohmann::json& edges) {
    std::map<std::string, std::vector<std::string>> succ;
    for (const auto& e : edges) succ[e["from"].get<std::string>()].push_back(e["to"].get<std::string>());
    std::map<std::string, int> color;  // 0 new, 1 on the stack, 2 done
    std::function<bool(const std::string&)> dfs = [&](const std::string& u) {
        color[u] = 1;
        for (const auto& v : succ[u]) {
            if (color[v] == 1) return true;
            if (color[v] == 0 && dfs(v)) return true;
        }
        color[u] = 2;
        return false;
    };
    for (const auto& kv : succ) if (color[kv.first] == 0 && dfs(kv.first)) return true;
    return false;
}

// route / router / max_select. "select" runs only what the router picks; it needs a
// router with a forward successor and an acyclic graph (cyclic routing is out of scope).
inline std::string check_route(const nlohmann::json& body, const nlohmann::json& nodes,
                               const nlohmann::json& edges, nlohmann::json& preset) {
    if (!absent(body, "max_select")) {
        const auto& m = body["max_select"];
        if (!m.is_number_integer() || m.get<long long>() < 1)
            return "'max_select' must be a positive whole number";
        preset["max_select"] = m;
    }
    if (absent(body, "route")) return "";
    if (!body["route"].is_string()) return "'route' must be \"select\" or \"all\"";
    const std::string route = body["route"].get<std::string>();
    if (route != "select" && route != "all") return "'route' must be \"select\" or \"all\"";
    preset["route"] = route;
    if (route == "all") return "";
    if (absent(body, "router") || !body["router"].is_string() || body["router"].get<std::string>().empty())
        return "'router' must name the routing node when 'route' is \"select\"";
    const std::string router = body["router"].get<std::string>();
    std::set<std::string> known;
    for (const auto& n : nodes) known.insert(n["name"].get<std::string>());
    bool has_successor = false;
    for (const auto& e : edges) {
        known.insert(e["from"].get<std::string>());
        known.insert(e["to"].get<std::string>());
        if (e["from"] == router) has_successor = true;
    }
    if (!known.count(router)) return "'router' " + router + " is not a node of this graph";
    if (!has_successor) return "'router' " + router + " has no edge to a candidate it could choose";
    if (has_cycle(edges)) return "'route' \"select\" is not supported on a cyclic graph";
    preset["router"] = router;
    return "";
}

inline Result sanitize(const nlohmann::json& body) {
    using nlohmann::json;
    Result r;
    if (!body.is_object()) { r.error = "the graph must be a JSON object"; return r; }
    if (!absent(body, "base_mode")) {
        if (!body["base_mode"].is_string()) { r.error = "'base_mode' must be a string"; return r; }
        r.preset["base_mode"] = body["base_mode"];
    }
    for (const char* k : {"nodes", "edges"}) {
        if (!absent(body, k) && !body[k].is_array()) {
            r.error = std::string("'") + k + "' must be a list";
            return r;
        }
    }

    json nodes = json::array();
    if (!absent(body, "nodes")) {
        size_t i = 0;
        for (const auto& n : body["nodes"]) {
            ++i;
            json node;
            const std::string bad = check_node(n, node);
            if (!bad.empty()) { r.error = "node " + std::to_string(i) + " " + bad; return r; }
            nodes.push_back(node);
        }
    }
    r.preset["nodes"] = nodes;

    json edges = json::array();
    if (!absent(body, "edges")) {
        size_t i = 0;
        for (const auto& e : body["edges"]) {
            ++i;
            if (!e.is_object() || !e.contains("from") || !e.contains("to")
                || !e["from"].is_string() || !e["to"].is_string()) {
                r.error = "edge " + std::to_string(i) + " needs string 'from' and 'to'";
                return r;
            }
            if (e["from"] == e["to"]) { ++r.self_loops; continue; }
            edges.push_back(json{{"from", e["from"]}, {"to", e["to"]}});
        }
    }
    r.preset["edges"] = edges;

    if (!absent(body, "rounds")) {
        if (!body["rounds"].is_number_integer()) { r.error = "'rounds' must be a whole number"; return r; }
        r.preset["rounds"] = json_kind::clamped(body["rounds"], 1, kMaxGraphRounds);
    }
    r.error = check_route(body, nodes, edges, r.preset);
    return r;
}

} // namespace graph_sanitize
