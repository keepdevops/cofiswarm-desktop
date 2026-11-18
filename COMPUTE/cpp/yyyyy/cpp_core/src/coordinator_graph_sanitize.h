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
#include <string>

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
    return r;
}

} // namespace graph_sanitize
