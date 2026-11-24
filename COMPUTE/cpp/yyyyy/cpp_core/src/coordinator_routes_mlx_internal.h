#pragma once
// Internal to the native MLX coordinator routes: routing helpers and the work
// split out of coordinator_routes_mlx.cpp (stream dispatch, submit fan-out,
// roster JSON) to keep it under the size limit. Every route registration, and
// the memory guard / eviction preamble of submit and stream, stays in
// coordinator_routes_mlx.cpp.
#ifdef MATRIX_MLX_NATIVE_COORD
#include "coordinator_routes_architect_stream_parse.h"
#include "coordinator_routes_mlx.h"
#include "json.hpp"

#include <map>
#include <string>
#include <vector>

namespace mlx_routes {

// MS-68 Phase 2b: resolve whether an agent runs in-process for this build.
//   "inproc" → always in-process.
//   "auto"   → in-process when the agent is MLX-eligible (this is an embed
//              build, so the lane is available); otherwise HTTP.
//   "http"/other → HTTP.
// In a non-embed build the call sites are compiled out, so everything is HTTP.
#ifdef MATRIX_MLX_INPROC
inline bool resolve_inproc(const Agent& agent) {
    if (agent.dispatch == "inproc") return true;
    if (agent.dispatch == "auto")
        return agent.engine == "mlx" && !agent.model.empty();
    return false;
}
#endif

// Routing decision string for observability (works in every build).
inline std::string dispatch_route(const Agent& agent) {
#ifdef MATRIX_MLX_INPROC
    return resolve_inproc(agent) ? "inproc" : "http";
#else
    (void)agent;
    return "http";
#endif
}

/** The prompt the agents get: PROMPT, or for a follow-up, PROMPT with the session's
 *  earlier context (the same continuation /api/architect/stream sends). */
std::string agent_prompt(CoordinatorState& st, const stream_parse::StreamRequest& in,
                         const std::string& session_id, const std::string& prompt);

/** The recall meta for a run that asked for recall, which these routes do not do;
 *  null when it did not ask. */
inline nlohmann::json recall_meta(const stream_parse::StreamRequest& in) {
    if (!in.use_rag) return nullptr;
    return {{"requested", true}, {"used", false}, {"hits", nlohmann::json::array()},
            {"reason", "Recall is not supported on this route"}};
}

/** SSE body of POST /api/mlx/stream: run the agents for MODE on SENT, persist the run
 *  under PROMPT (what the user typed), emit done.
 *  RAG_META, unless null, is emitted first as a `rag` event. */
bool stream_dispatch(httplib::DataSink& sink, const std::vector<Agent>& mlx_agents,
                     const std::string& prompt, const std::string& sent,
                     const std::string& session_id, const std::string& mode,
                     double temperature, const std::string& run_id, bool save_to_rag,
                     const nlohmann::json& rag_meta, CoordinatorState& st);

/** Flat broadcast for POST /api/mlx/submit. Fills OUTPUTS by agent name and
 *  returns their concatenation in roster order. */
std::string broadcast(const std::vector<Agent>& mlx_agents, const std::string& prompt,
                      std::map<std::string, std::string>& outputs);

/** {agent_name: {port, engine, model, system_prompt, context, max_tokens}}. */
nlohmann::json agents_json(const CoordinatorState& st);

}  // namespace mlx_routes
#endif  // MATRIX_MLX_NATIVE_COORD
