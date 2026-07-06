#include "coordinator_routes_architect_stream_modes.h"
#include "modes/pipeline_prompts.h"

#include <map>
#include <set>
#include <string>
#include <utility>
#include <vector>

// Phase B: the topology-driven ("graph") execution mode. Runs the per-mode
// `edges` as a DAG — each node executes after its predecessors, receiving their
// outputs as fan-in context; nodes with no unmet dependency run concurrently as
// a layer. This is a strict generalization of pipeline (a linear DAG) and the
// cascade broadcast (a one-layer fan-out), and it emits the same token /
// agent_done / synthesis events, so the existing SSE consumers work unchanged.
// Cyclic patterns are rejected by graph_mode_active and fall back to their base
// mode until Phase C (bounded iteration).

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

// Kahn topological sort into parallel layers. Returns false if a cycle remains
// (some node never reaches in-degree 0), leaving layers_out with the acyclic
// prefix it managed to peel.
bool topo_layers(const GraphModel& g,
                 std::vector<std::vector<std::string>>& layers_out) {
    std::map<std::string, int> indeg = g.indeg;
    std::vector<std::string> ready;
    for (const auto& n : g.nodes) if (indeg[n] == 0) ready.push_back(n);
    size_t ordered = 0;
    while (!ready.empty()) {
        layers_out.push_back(ready);
        std::vector<std::string> next;
        for (const auto& n : ready) {
            ++ordered;
            auto it = g.succ.find(n);
            if (it == g.succ.end()) continue;
            for (const auto& s : it->second)
                if (--indeg[s] == 0) next.push_back(s);
        }
        ready.swap(next);
    }
    return ordered == g.nodes.size();
}

}  // namespace

bool graph_mode_active(const nlohmann::json& cfg,
                       const std::vector<Agent>& agents,
                       const std::string& synth_name) {
    GraphModel g = build_graph(cfg, agents, synth_name);
    if (g.edge_count == 0) return false;            // no usable edges → legacy mode
    std::vector<std::vector<std::string>> layers;
    return topo_layers(g, layers);                  // acyclic only (Phase B)
}

void run_stream_graph_mode(const std::vector<Agent>& agents,
                           const nlohmann::json& cfg,
                           const std::string& synth_name,
                           const Agent* synth_agent,
                           const std::string& prompt,
                           std::atomic<bool>* cancel,
                           const WriteEventFn& write_event,
                           std::map<std::string, std::string>& outputs,
                           std::vector<std::string>& participants,
                           const std::string& session_id) {
    GraphModel g = build_graph(cfg, agents, synth_name);
    std::vector<std::vector<std::string>> layers;
    if (!topo_layers(g, layers)) {
        // Defensive: the caller gates on graph_mode_active, so a cycle here means
        // the config changed under us. Degrade to a flat broadcast + synthesis so
        // the run still produces output rather than silently dropping the cycle.
        write_event("error", nlohmann::json({
            {"error", "graph has a cycle; running participants in parallel"}}).dump());
        std::vector<const Agent*> all;
        for (const auto& n : g.nodes) { all.push_back(g.by_name[n]); participants.push_back(n); }
        stream_parallel_agents(all, prompt, cancel, write_event, outputs, session_id);
        run_stream_synthesis(synth_agent, prompt, "graph", participants,
                             outputs, cancel, write_event);
        return;
    }

    // Bound each fan-in source under the per-stage char budget (0 = uncapped),
    // reusing the pipeline knob so wide fan-in can't blow the KV window.
    int per_source_cap = 0;
    if (cfg.contains("stage_context_chars") && cfg["stage_context_chars"].is_number_integer())
        per_source_cap = cfg["stage_context_chars"].get<int>();

    const int total = static_cast<int>(g.nodes.size());
    int step = 0;
    for (size_t li = 0; li < layers.size(); ++li) {
        if (cancel && cancel->load()) break;
        std::vector<std::pair<const Agent*, std::string>> work;
        work.reserve(layers[li].size());
        for (const auto& name : layers[li]) {
            ++step;
            write_event("stage", nlohmann::json({
                {"step", step}, {"total", total},
                {"agent", name}, {"layer", static_cast<int>(li)}
            }).dump());
            // Predecessors are always in earlier (already-joined) layers, so their
            // outputs are committed before this layer reads them.
            std::string node_prompt;
            auto pit = g.preds.find(name);
            if (pit == g.preds.end() || pit->second.empty()) {
                node_prompt = prompt;  // source node → raw user request
            } else {
                std::vector<std::pair<std::string, std::string>> upstream;
                upstream.reserve(pit->second.size());
                for (const auto& p : pit->second) {
                    auto oit = outputs.find(p);
                    upstream.emplace_back(p, oit != outputs.end() ? oit->second : "");
                }
                node_prompt = build_graph_fanin_prompt(prompt, upstream, per_source_cap);
            }
            work.emplace_back(g.by_name[name], std::move(node_prompt));
            participants.push_back(name);
        }
        stream_parallel_staged(work, cancel, write_event, outputs, session_id);
    }

    // Optional final reduction — mirrors cascade/pipeline. No-op when the mode has
    // no synthesizer (e.g. flat-mapped swarm/fanout), leaving sink outputs in the
    // outputs map for the UI.
    run_stream_synthesis(synth_agent, prompt, "graph", participants,
                         outputs, cancel, write_event);
}
