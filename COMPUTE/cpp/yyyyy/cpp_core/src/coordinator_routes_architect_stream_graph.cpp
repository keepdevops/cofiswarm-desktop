#include "json_kind.h"
#include "coordinator_graph_rounds.h"
#include "graph_verdict.h"
#include "coordinator_routes_architect_stream_modes.h"
#include "modes/pipeline_prompts.h"
#include "recall_cap.h"
#include "coordinator_custom_modes.h"
#include "graph_route_run.h"

#include <algorithm>
#include <functional>
#include <iostream>
#include <map>
#include <set>
#include <string>
#include <utility>
#include <vector>

// The topology-driven ("graph") execution mode. Runs the per-mode `edges` as a
// DAG — each node executes after its predecessors, receiving their outputs as
// fan-in context; nodes with no unmet dependency run concurrently as a layer.
// This is a strict generalization of pipeline (a linear DAG) and the cascade
// broadcast (a one-layer fan-out), and it emits the same token / agent_done /
// synthesis events, so the existing SSE consumers work unchanged.
//
// Cyclic patterns run too (Phase C, bounded iteration): find_back_edges()
// classifies the feedback arcs, the rest is layered as a DAG, and the whole
// thing is replayed up to `rounds` times with back-edges reading the PREVIOUS
// round's output; a SHIP in every loop ends them early (graph_verdict.h). That
// is what makes debate (moderator ⇄ debater, opponent ⇄ opponent) and reflective
// (generate → critique → improve → generate) execute as drawn rather than
// degrading to their base mode.

namespace {

// The DAG built over the non-synthesizer roster from cfg["edges"]. Edges with an
// endpoint outside the node set (unknown agent or the synthesizer) are ignored.
struct GraphModel {
    std::vector<std::string> nodes;                        // roster order, minus synth
    std::map<std::string, const Agent*> by_name;
    std::map<std::string, std::vector<std::string>> preds;
    std::map<std::string, std::vector<std::string>> succ;
    std::map<std::string, int> indeg;
    int edge_count = 0;
};

GraphModel build_graph(const nlohmann::json& cfg,
                       const std::vector<Agent>& agents,
                       const std::string& synth_name) {
    GraphModel g;
    std::set<std::string> node_set;
    for (const auto& a : agents) {
        if (a.name == synth_name) continue;
        g.nodes.push_back(a.name);
        g.by_name[a.name] = &a;
        g.indeg[a.name] = 0;
        node_set.insert(a.name);
    }
    if (!cfg.contains("edges") || !cfg["edges"].is_array()) return g;
    std::set<std::pair<std::string, std::string>> seen;
    for (const auto& e : cfg["edges"]) {
        if (!e.is_object() || !e.contains("from") || !e.contains("to")
            || !e["from"].is_string() || !e["to"].is_string()) continue;
        const std::string f = e["from"].get<std::string>();
        const std::string t = e["to"].get<std::string>();
        if (f == t) continue;
        if (!node_set.count(f) || !node_set.count(t)) continue;
        if (!seen.insert({f, t}).second) continue;
        g.succ[f].push_back(t);
        g.preds[t].push_back(f);
        g.indeg[t] += 1;
        g.edge_count += 1;
    }
    return g;
}

using EdgeSet = std::set<std::pair<std::string, std::string>>;

// Classify feedback (back) edges with a DFS: an edge u→v is a back-edge when v
// is still on the DFS stack (an ancestor of u). Removing exactly this set turns
// any digraph into a DAG — the standard feedback-arc result — which is what lets
// bounded iteration model cycles (debate ⇄, reflective loops) as a DAG replayed
// up to K rounds, with back-edges reading the previous round's output. Rosters are
// small, so a recursive DFS is fine.
EdgeSet find_back_edges(const GraphModel& g) {
    enum Color { White, Gray, Black };
    std::map<std::string, Color> color;
    for (const auto& n : g.nodes) color[n] = White;
    EdgeSet back;
    std::function<void(const std::string&)> dfs = [&](const std::string& u) {
        color[u] = Gray;
        auto it = g.succ.find(u);
        if (it != g.succ.end()) {
            for (const auto& v : it->second) {
                if (color[v] == Gray) back.insert({u, v});   // edge to an ancestor
                else if (color[v] == White) dfs(v);
            }
        }
        color[u] = Black;
    };
    for (const auto& n : g.nodes) if (color[n] == White) dfs(n);
    return back;
}

// Kahn layering over the forward DAG (all edges except `back`). Guaranteed to
// cover every node because removing the back-edges leaves an acyclic graph.
std::vector<std::vector<std::string>> forward_layers(const GraphModel& g,
                                                     const EdgeSet& back) {
    std::map<std::string, int> indeg;
    for (const auto& n : g.nodes) indeg[n] = 0;
    for (const auto& kv : g.succ)
        for (const auto& v : kv.second)
            if (!back.count({kv.first, v})) indeg[v] += 1;
    std::vector<std::string> ready;
    for (const auto& n : g.nodes) if (indeg[n] == 0) ready.push_back(n);
    std::vector<std::vector<std::string>> layers;
    while (!ready.empty()) {
        layers.push_back(ready);
        std::vector<std::string> next;
        for (const auto& n : ready) {
            auto it = g.succ.find(n);
            if (it == g.succ.end()) continue;
            for (const auto& s : it->second) {
                if (back.count({n, s})) continue;  // back-edge: not a forward dep
                if (--indeg[s] == 0) next.push_back(s);
            }
        }
        ready.swap(next);
    }
    return layers;
}

}  // namespace

bool graph_mode_active(const nlohmann::json& cfg,
                       const std::vector<Agent>& agents,
                       const std::string& synth_name,
                       const std::string& mode_name) {
    // Any non-empty edge set is executable on a graph mode: acyclic graphs run
    // in one pass, cyclic ones run as bounded iteration (Phase C).
    GraphModel g = build_graph(cfg, agents, synth_name);
    if (g.edge_count == 0) return false;
    if (custom_modes::is_reserved_mode_name(mode_name)) {
        std::cerr << "⚠️  ignoring " << g.edge_count << " saved edges on built-in mode '"
                  << mode_name << "' — save them as a graph mode" << std::endl;
        return false;
    }
    return true;
}

void run_stream_graph_mode(const std::vector<Agent>& agents,
                           const nlohmann::json& cfg,
                           const std::string& synth_name,
                           const Agent* synth_agent,
                           const RecallPrompt& prompt,
                           std::atomic<bool>* cancel,
                           const WriteEventFn& write_event,
                           std::map<std::string, std::string>& outputs,
                           std::vector<std::string>& participants,
                           const std::string& session_id,
                           nlohmann::json* route_meta) {
    GraphModel g = build_graph(cfg, agents, synth_name);
    const EdgeSet back = find_back_edges(g);
    const auto layers = forward_layers(g, back);
    const auto loops = graph_verdict::loops(g.succ, back);

    // Cyclic graphs iterate; acyclic ones run exactly once (Phase B behavior).
    // `rounds` (default 2) is honored only when the graph actually has feedback
    // edges, so an acyclic pattern never wastefully re-runs.
    int rounds = 1;
    if (!back.empty()) {
        rounds = 2;
        if (cfg.contains("rounds") && cfg["rounds"].is_number_integer()) {
            rounds = json_kind::clamped(cfg["rounds"], 1, kMaxGraphRounds);  // never wraps
            if (cfg["rounds"] != rounds)
                std::cerr << "⚠️  [graph] rounds " << cfg["rounds"].dump() << " out of range; using " << rounds << std::endl;
        }
    }

    // Bound each fan-in source under the per-stage char budget (0 = uncapped),
    // reusing the pipeline knob so wide fan-in can't blow the KV window.
    int per_source_cap = 0;
    if (cfg.contains("stage_context_chars") && cfg["stage_context_chars"].is_number_integer())
        per_source_cap = cfg["stage_context_chars"].get<int>();

    int total = static_cast<int>(g.nodes.size()) * rounds;
    int step = 0;

    // route "select": the router classifies instead of answering (graph_route.h).
    graph_route::Config rc = graph_route::config_from(cfg);
    std::set<std::string> skipped;
    std::vector<std::string> order;
    for (const auto& layer : layers) order.insert(order.end(), layer.begin(), layer.end());
    std::vector<std::string> route_succ;
    if (rc.select) {
        const auto it = g.succ.find(rc.router);
        if (it != g.succ.end()) route_succ = it->second;
    }
    const auto gate = graph_route::begin(
        rc, !back.empty(), g.by_name.count(rc.router) > 0, route_succ);
    if (gate.blocked) {
        graph_route::announce(rc.router, gate.blocked_sel, write_event, route_meta);
        rc.select = false;
    }
    for (int round = 0; round < rounds; ++round) {
        if (cancel && cancel->load()) break;
        // Snapshot the prior round so back-edges (feedback) read last round's
        // output while forward edges read this round's, as each layer commits.
        const std::map<std::string, std::string> prev_outputs = outputs;
        std::map<std::string, std::set<std::string>> shown;  // node -> upstreams with work in its prompt
        for (size_t li = 0; li < layers.size(); ++li) {
            if (cancel && cancel->load()) break;
            std::vector<std::pair<const Agent*, std::string>> work;
            work.reserve(layers[li].size());
            for (const auto& name : layers[li]) {
                if (skipped.count(name)) continue;  // its predecessors were not routed to
                ++step;
                write_event("stage", nlohmann::json({
                    {"step", step}, {"total", total}, {"agent", name},
                    {"layer", static_cast<int>(li)}, {"round", round}
                }).dump());
                if (rc.select && name == rc.router) {  // classifies instead of answering
                    auto sel = graph_route::classify(*g.by_name[name], g.succ[name],
                        agents, prompt.text, rc.max_select, cancel);
                    if (graph_route::take(cancel && cancel->load(), sel, order, g.preds, rc.router)
                        == graph_route::AfterClassify::Stopped) {
                        std::cerr << "[graph] stopped during routing" << std::endl;
                        return;
                    }
                    skipped = std::set<std::string>(sel.skipped.begin(), sel.skipped.end());
                    total -= static_cast<int>(skipped.size());
                    graph_route::announce(rc.router, sel, write_event, route_meta);
                    write_event("agent_done", nlohmann::json({{"agent", name}}).dump());
                    continue;
                }
                // Fan-in: forward predecessors from THIS round (already committed
                // by an earlier layer); back-edge predecessors from the PREVIOUS
                // round's snapshot (absent in round 0 → skipped, node runs on the
                // raw prompt).
                std::vector<std::pair<std::string, std::string>> upstream;
                auto pit = g.preds.find(name);
                if (pit != g.preds.end()) {
                    for (const auto& p : pit->second) {
                        // The router's selection is not upstream work; skipped nodes did none.
                        if ((rc.select && p == rc.router) || skipped.count(p)) continue;
                        if (back.count({p, name})) {
                            auto it = prev_outputs.find(p);
                            if (it != prev_outputs.end() && !it->second.empty())
                                upstream.emplace_back(p, it->second);
                        } else {
                            auto it = outputs.find(p);
                            upstream.emplace_back(p, it != outputs.end() ? it->second : "");
                        }
                    }
                }
                // A blank output or another critic's SHIP is nothing to judge.
                for (const auto& [from, output] : upstream)
                    if (!graph_verdict::is_blank(per_source_cap > 0 ? output.substr(0, per_source_cap) : output)
                        && graph_verdict::parse(output) != graph_verdict::Verdict::Ship)
                        shown[name].insert(from);
                std::string node_prompt = recall_cap::wrap_fitting(
                    *g.by_name[name], prompt.for_agent(name), prompt.text, [&](const std::string& p) {
                        // no upstream: a source (or round-0 node with only back-edges)
                        return upstream.empty() ? p : build_graph_fanin_prompt(
                            p, upstream, per_source_cap, asks_for_verdict(g.by_name[name]->system_prompt));
                    });
                work.emplace_back(g.by_name[name], std::move(node_prompt));
                if (round == 0) participants.push_back(name); // unique contributors
            }
            // A refused node has no output for the layers after it, and they would
            // invent work from nothing. The user has already seen the refusal.
            if (!stream_parallel_staged(work, cancel, write_event, outputs, session_id)) {
                std::cerr << "[graph] stopped: an engine refused a node" << std::endl;
                return;
            }
        }
        // A SHIP in every loop ends the rounds. Every node commits its output (maybe
        // empty) each round, so `outputs` holds only this round's replies here.
        if (round + 1 < rounds && !(cancel && cancel->load())
            && graph_verdict::should_stop(outputs, loops, shown)) {
            std::cerr << "[graph] stopped after round " << round + 1 << " of " << rounds << ": SHIP" << std::endl;
            write_event("graph_stop", nlohmann::json({{"round", round + 1}, {"rounds", rounds}}).dump());
            break;
        }
    }

    // Optional final reduction over the last round's outputs — mirrors
    // cascade/pipeline. No-op when the mode has no synthesizer (e.g. flat-mapped
    // swarm/fanout), leaving sink outputs in the outputs map for the UI.
    run_stream_synthesis(synth_agent, prompt.text, "graph", participants,
                         outputs, cancel, write_event);
}
