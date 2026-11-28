#pragma once

#include "coordinator_routes_architect_synthesis.h"
#include "agent.h"
#include "recall_prompt.h"
#include "json.hpp"

#include <atomic>
#include <map>
#include <string>
#include <utility>
#include <vector>

// session_id is threaded through to stream_agent so MLX replies are recorded (MS-149).
// Non-MLX agents ignore it.
void stream_parallel_agents(const std::vector<const Agent*>& parallel_agents,
                            const RecallPrompt& prompt,
                            std::atomic<bool>* cancel,
                            const WriteEventFn& write_event,
                            std::map<std::string, std::string>& outputs,
                            const std::string& session_id = "");

// Like stream_parallel_agents, but each agent gets its OWN prompt (a graph
// layer where independent nodes run concurrently on distinct fan-in prompts).
// Thread-join barrier, the same as stream_parallel_agents.
// Returns false when an engine refused a node, so the caller can stop there.
bool stream_parallel_staged(
    const std::vector<std::pair<const Agent*, std::string>>& work,
    std::atomic<bool>* cancel,
    const WriteEventFn& write_event,
    std::map<std::string, std::string>& outputs,
    const std::string& session_id = "");

// graph: execute the per-mode edges as a DAG — each node runs after its
// predecessors, receiving their outputs as fan-in context; independent nodes in
// a layer run in parallel. Then the optional synthesizer reduces all outputs.
// Precondition: graph_mode_active(cfg, agents, synth_name, mode_name) is true.
void run_stream_graph_mode(const std::vector<Agent>& agents,
                           const nlohmann::json& cfg,
                           const std::string& synth_name,
                           const Agent* synth_agent,
                           const RecallPrompt& prompt,
                           std::atomic<bool>* cancel,
                           const WriteEventFn& write_event,
                           std::map<std::string, std::string>& outputs,
                           std::vector<std::string>& participants,
                           const std::string& session_id = "",
                           nlohmann::json* route_meta = nullptr);  // the route event, for history

// True when cfg carries at least one edge whose endpoints are both non-synth
// roster agents AND the mode is a graph mode. Acyclicity is NOT required: an
// acyclic graph runs in a single pass, a cyclic one runs as bounded iteration
// (Phase C). Built-in modes (flat/pipeline/cascade/router) always return false,
// so a stale edge set in an old config cannot turn them into DAGs; that case is
// logged. Graph modes are registered from /api/graphs by custom_modes.
bool graph_mode_active(const nlohmann::json& cfg,
                       const std::vector<Agent>& agents,
                       const std::string& synth_name,
                       const std::string& mode_name);

void run_stream_pipeline_mode(const std::vector<Agent>& agents,
                              const nlohmann::json& cfg,
                              const std::string& synth_name,
                              const Agent* synth_agent,
                              const RecallPrompt& prompt,
                              const std::string& mode,
                              std::atomic<bool>* cancel,
                              const WriteEventFn& write_event,
                              std::map<std::string, std::string>& outputs,
                              std::vector<std::string>& participants,
                              const std::string& session_id = "");

void run_stream_router_mode(const std::vector<Agent>& agents,
                            const nlohmann::json& cfg,
                            const RecallPrompt& prompt,
                            std::atomic<bool>* cancel,
                            const WriteEventFn& write_event,
                            std::map<std::string, std::string>& outputs,
                            const std::string& session_id = "");

// flat: broadcast to every agent in parallel; no reducer.
void run_stream_flat_mode(const std::vector<Agent>& agents,
                          const std::string& synth_name,
                          const RecallPrompt& prompt,
                          std::atomic<bool>* cancel,
                          const WriteEventFn& write_event,
                          std::map<std::string, std::string>& outputs,
                          std::vector<std::string>& participants,
                          const std::string& session_id = "");

// cascade: parallel broadcast, then a synthesizer reduces all outputs into one.
void run_stream_cascade_mode(const std::vector<Agent>& agents,
                             const std::string& synth_name,
                             const Agent* synth_agent,
                             const RecallPrompt& prompt,
                             std::atomic<bool>* cancel,
                             const WriteEventFn& write_event,
                             std::map<std::string, std::string>& outputs,
                             std::vector<std::string>& participants,
                             const std::string& session_id = "");
