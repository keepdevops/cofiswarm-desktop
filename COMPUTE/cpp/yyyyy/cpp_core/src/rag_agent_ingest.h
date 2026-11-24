#pragma once
// Feed each agent's answer into the RAG store, keyed `agent://<session>/<id>`.
// This is the *only* source of RAG ingest: the store is grounded purely in prior
// in-session agent generation, never uploaded files. Used by the streaming, MLX
// and non-streaming routes. Fire-and-forget: a failure is logged and never blocks
// or fails the run.

#include "distillation_push.h"
#include "graph_verdict.h"
#include "json.hpp"
#include "modes/mode.h"
#include "stack_ports.h"

#include <cstdlib>
#include <exception>
#include <iostream>
#include <map>
#include <set>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace rag_ingest {

// An engine failure that a route stored as the agent's text.
inline bool is_failure(const std::string& text, const std::string& agent_id) {
    return modes::is_error_response(text, agent_id) || text.rfind("[inproc error]", 0) == 0;
}

// One /ingest-agent body per answer with text, in agent order; engine failures and
// bare verdicts are not answers. None without a session: there is no key to store
// them under.
inline std::vector<nlohmann::json> payloads(const std::string& session_id,
                                            const std::map<std::string, std::string>& outputs) {
    std::vector<nlohmann::json> out;
    if (session_id.empty()) return out;
    for (const auto& [agent_id, text] : outputs) {
        if (text.find_first_not_of(" \t\r\n\f\v") == std::string::npos) continue;
        if (is_failure(text, agent_id) || graph_verdict::is_bare(text)) continue;
        out.push_back({{"session_id", session_id}, {"agent_id", agent_id}, {"response", text}});
    }
    return out;
}

inline std::string target_url() {
    const char* env = std::getenv("RAG_INGEST_AGENT_URL");
    if (env && *env) return env;
    return stack_ports::loopback(stack_ports::rag(), "/ingest-agent");
}

// Why the post failed; empty when the sidecar took it.
inline std::string post_one(const std::string& url, const nlohmann::json& payload) {
    try {
        // Replace, not throw: an answer cut mid-character is still worth saving.
        const int status = distillation_push::post_jsonl(
            url, payload.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace));
        if (status >= 200 && status < 300) return "";
        return status < 0 ? "unreachable" : "HTTP " + std::to_string(status);
    } catch (const std::exception& e) {
        return e.what();  // post_all logs it
    }
}

// Try every body, then log one line for the run if any failed.
inline void post_all(const std::string& url, const std::vector<nlohmann::json>& bodies) {
    std::string agents;
    std::set<std::string> reasons;
    size_t failed = 0;
    for (const auto& body : bodies) {
        const std::string why = post_one(url, body);
        if (why.empty()) continue;
        agents += (failed++ ? ", " : "") + body.value("agent_id", std::string());
        reasons.insert(why);
    }
    if (!failed) return;
    std::string why;
    for (const auto& r : reasons) why += (why.empty() ? "" : "; ") + r;
    std::cerr << "⚠️ [dispatch] rag ingest failed for " + std::to_string(failed) + " of "
                 + std::to_string(bodies.size()) + " answer(s) (" + agents + ") to " + url
                 + ": " + why + "\n" << std::flush;
}

// Post the bodies in order on one detached thread.
inline void post_async(std::vector<nlohmann::json> bodies) {
    if (bodies.empty()) return;
    const size_t count = bodies.size();
    try {
        std::thread([url = target_url(), bodies = std::move(bodies)]() {
            post_all(url, bodies);
        }).detach();
    } catch (const std::exception& e) {
        std::cerr << "⚠️ [dispatch] rag ingest failed to start for " << count
                  << " answer(s): " << e.what() << std::endl;
    }
}

} // namespace rag_ingest
