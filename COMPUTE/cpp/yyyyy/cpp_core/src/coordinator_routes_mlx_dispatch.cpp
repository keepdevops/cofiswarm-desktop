#ifdef MATRIX_MLX_NATIVE_COORD
// Work split out of coordinator_routes_mlx.cpp; see coordinator_routes_mlx_internal.h.
#include "coordinator_routes_mlx_internal.h"
#include "agent_client.h"
#include "agent_client_pool.h"
#include "agent_stream.h"
#include "coordinator_routes_architect_persist.h"
#include "model_registry.h"
#include "session_store.h"
#include "synthesis_budget.h"

#include <iostream>
#include <future>
#include <mutex>

using json = nlohmann::json;

namespace mlx_routes {

std::string agent_prompt(CoordinatorState& st, const stream_parse::StreamRequest& in,
                         const std::string& session_id, const std::string& prompt) {
    if (!in.followup) return prompt;
    std::lock_guard<std::mutex> lock(st.sessions_mutex);
    return session_build_continuation(st.sessions, session_id, prompt, in.context_policy).prompt;
}

bool stream_dispatch(httplib::DataSink& sink, const std::vector<Agent>& mlx_agents,
                     const std::string& prompt, const std::string& sent,
                     const std::string& session_id, const std::string& mode,
                     double temperature, const std::string& run_id, bool save_to_rag,
                     const json& rag_meta, CoordinatorState& st) {
    std::mutex sink_mu;
    auto emit = [&](const std::string& event, const json& data) {
        std::lock_guard<std::mutex> lk(sink_mu);
        if (!sink.is_writable()) return;
        std::string frame = "event: " + event + "\ndata: " + data.dump() + "\n\n";
        sink.write(frame.data(), frame.size());
    };

    if (!rag_meta.is_null()) emit("rag", rag_meta);

    // Per-agent helper: agent_start → stream (tokens) → agent_end
    // Collects output per agent for history persistence (MS-149)
    std::mutex out_mu;
    std::map<std::string, std::string> outputs;

    auto run_one = [&](const Agent& agent) {
        // MS-68 2b: surface the resolved routing decision (inproc|http).
        emit("agent_start", {{"agent_id", agent.name},
                             {"dispatch", dispatch_route(agent)}});
        std::string agent_out;
        try {
            auto on_tok = [&](const std::string& delta) {
                emit("token", {{"text", delta}, {"agent_id", agent.name}});
            };
#ifdef MATRIX_MLX_INPROC
            // MS-161 Phase C / MS-68 2b: stream in-process (inproc or auto).
            if (resolve_inproc(agent)) {
                const int mt = agent.max_tokens > 0 ? agent.max_tokens : 512;
                auto sr = model_mem::ModelRegistry::instance().generate_stream(agent, sent, mt, on_tok, session_id);
                agent_out = sr.ok ? sr.text : ("[inproc error] " + sr.error);
            } else
#endif
            {
                std::lock_guard<std::mutex> port_lk(
                    mlx_coordinator::port_mutex(agent.port));
                agent_out = agent_stream::stream_agent(
                    agent, agent.system_prompt, sent, on_tok, nullptr, session_id);
            }
        } catch (const std::exception& e) {
            std::cerr << "❌ [mlx/dispatch] " << agent.name << " failed: " << e.what() << std::endl;
            emit("error", {{"error", e.what()}, {"agent_id", agent.name}});
        }
        { std::lock_guard<std::mutex> lk(out_mu); outputs[agent.name] = agent_out; }
        emit("agent_end", {{"agent_id", agent.name}});
    };

    if (mode == "pipeline") {
        for (const auto& agent : mlx_agents) run_one(agent);
    } else if (mode == "cascade" && mlx_agents.size() > 1) {
        // MS-137: cascade — parallel broadcast, then role-based synthesizer step.
        // Synthesizer: first agent tagged "synthesis*", else last in roster.
        const Agent* synth_ptr = nullptr;
        for (const auto& a : mlx_agents)
            for (const auto& tag : a.tags)
                if (tag.rfind("synthesis", 0) == 0) { synth_ptr = &a; break; }
        if (!synth_ptr) synth_ptr = &mlx_agents.back();
        const std::string synth_name = synth_ptr->name;
        const Agent synth_agent     = *synth_ptr;

        // Broadcast to all non-synthesizer agents in parallel
        {
            std::vector<std::future<void>> futures;
            for (const auto& a : mlx_agents) {
                if (a.name == synth_name) continue;
                const Agent ac = a;
                futures.push_back(std::async(std::launch::async,
                    [ac, &run_one]() { run_one(ac); }));
            }
            for (auto& f : futures) f.get();
        }

        // Collect healthy broadcaster outputs for synthesis prompt
        std::vector<std::pair<std::string, std::string>> contributors;
        {
            std::lock_guard<std::mutex> lk(out_mu);
            for (const auto& a : mlx_agents) {
                if (a.name == synth_name) continue;
                auto it = outputs.find(a.name);
                if (it != outputs.end() && !it->second.empty())
                    contributors.push_back({a.name, it->second});
            }
        }

        emit("synthesis_start", {{"agent_id", synth_name}});
        emit("agent_start",     {{"agent_id", synth_name}});

        const std::string synth_prompt =
            synthesis_budget::build_stream_synthesis_prompt(
                sent, contributors, &synth_agent);
        std::string synth_out;
        auto synth_on_tok = [&](const std::string& delta) {
            emit("token", {{"text", delta}, {"agent_id", synth_name}});
        };
        try {
#ifdef MATRIX_MLX_INPROC
            // MS-161 Phase C / MS-68 2b: synthesizer step in-process (inproc or auto).
            if (resolve_inproc(synth_agent)) {
                const int mt = synth_agent.max_tokens > 0 ? synth_agent.max_tokens : 512;
                auto sr = model_mem::ModelRegistry::instance().generate_stream(
                    synth_agent, synth_prompt, mt, synth_on_tok);
                synth_out = sr.ok ? sr.text : ("[inproc error] " + sr.error);
            } else
#endif
            {
                std::lock_guard<std::mutex> port_lk(
                    mlx_coordinator::port_mutex(synth_agent.port));
                synth_out = agent_stream::stream_agent(
                    synth_agent, synth_agent.system_prompt, synth_prompt,
                    synth_on_tok, nullptr, session_id);
            }
        } catch (const std::exception& e) {
            std::cerr << "❌ [mlx/dispatch] synthesis " << synth_name << " failed: " << e.what() << std::endl;
            emit("error", {{"error", e.what()}, {"agent_id", synth_name}});
        }
        { std::lock_guard<std::mutex> lk(out_mu); outputs[synth_name] = synth_out; }
        emit("agent_end", {{"agent_id", synth_name}});
    } else {
        // flat, or cascade with a single agent (degrade to flat)
        std::vector<std::future<void>> futures;
        futures.reserve(mlx_agents.size());
        for (const auto& a : mlx_agents)
            futures.push_back(std::async(std::launch::async,
                [a, &run_one]() { run_one(a); }));
        for (auto& f : futures) f.get();
    }

    // MS-149: persist run to global history + sessions; emit session event
    bool stopped = false;  // the client went away; the engines still ran to the end
    {
        std::lock_guard<std::mutex> lk(sink_mu);
        stopped = !sink.is_writable();
    }
    if (stopped) std::cerr << "[mlx/stream] client gone; run recorded as stopped" << std::endl;
    persist_stream_run(prompt, temperature, mode, session_id, run_id, "",
                       outputs, st, emit, json::object(), "", stopped, save_to_rag);

    emit("done", {{"session_id", session_id}});
    std::lock_guard<std::mutex> lk(sink_mu);
    sink.done();
    return true;
}

std::string broadcast(const std::vector<Agent>& mlx_agents, const std::string& prompt,
                      std::map<std::string, std::string>& outputs) {
    // Flat broadcast — collect per-agent outputs for history
    std::vector<std::future<std::string>> futures;
    futures.reserve(mlx_agents.size());
    for (const auto& agent : mlx_agents) {
        futures.push_back(std::async(std::launch::async, [agent, prompt]() -> std::string {
#ifdef MATRIX_MLX_INPROC
            // MS-161/MS-68 2b: in-process dispatch (inproc or resolved auto).
            if (resolve_inproc(agent)) {
                const int mt = agent.max_tokens > 0 ? agent.max_tokens : 512;
                auto r = model_mem::ModelRegistry::instance().generate(agent, prompt, mt);
                return r.ok ? r.text : ("[inproc error] " + r.error);
            }
#endif
            std::lock_guard<std::mutex> lk(mlx_coordinator::port_mutex(agent.port));
            return call_agent(agent, prompt);
        }));
    }
    std::string result;
    for (size_t i = 0; i < futures.size(); ++i) {
        const std::string text = futures[i].get();
        outputs[mlx_agents[i].name] = text;
        result += text;
    }
    return result;
}

json agents_json(const CoordinatorState& st) {
    // Return {agent_name: {port, engine, model, system_prompt}} — parity with Python
    json agents = json::object();
    for (const auto& a : st.agents) {
        if (a.engine != "mlx") continue;
        agents[a.name] = {
            {"port",          a.port},
            {"engine",        a.engine},
            {"model",         a.model},
            {"system_prompt", a.system_prompt},
            {"context",       a.context_window},
            {"max_tokens",    a.max_tokens},
        };
    }
    return agents;
}

}  // namespace mlx_routes
#endif  // MATRIX_MLX_NATIVE_COORD
