#pragma once
// Feed each agent's answer into the RAG store, keyed `agent://<session>/<id>`.
// This is the *only* source of RAG ingest: the store is grounded purely in prior
// in-session agent generation, never uploaded files. Used by the streaming, MLX
// and non-streaming routes. Fire-and-forget: a failure is logged and never blocks
// or fails the run.

#include "distillation_push.h"
#include "json.hpp"
#include "stack_ports.h"

#include <cstdlib>
#include <exception>
#include <iostream>
#include <map>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace rag_ingest {

// One /ingest-agent body per answer with text, in agent order. None without a
// session: there is no key to store them under.
inline std::vector<nlohmann::json> payloads(const std::string& session_id,
                                            const std::map<std::string, std::string>& outputs) {
    std::vector<nlohmann::json> out;
    if (session_id.empty()) return out;
    for (const auto& [agent_id, text] : outputs) {
        if (text.find_first_not_of(" \t\r\n\f\v") == std::string::npos) continue;
        out.push_back({{"session_id", session_id}, {"agent_id", agent_id}, {"response", text}});
    }
    return out;
}

inline std::string target_url() {
    const char* env = std::getenv("RAG_INGEST_AGENT_URL");
    if (env && *env) return env;
    return stack_ports::loopback(stack_ports::rag(), "/ingest-agent");
}

inline void post_one(const std::string& url, const nlohmann::json& payload) {
    const std::string agent = payload.value("agent_id", std::string());
    try {
        // Replace, not throw: an answer cut mid-character is still worth saving.
        const int status = distillation_push::post_jsonl(
            url, payload.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace));
        if (status < 200 || status >= 300)
            std::cerr << "⚠️ [dispatch] rag ingest agent=" << agent << " to " << url << " answered "
                      << (status < 0 ? std::string("nothing (unreachable)") : "HTTP " + std::to_string(status))
                      << std::endl;
    } catch (const std::exception& e) {
        std::cerr << "⚠️ [dispatch] rag ingest failed agent=" << agent
                  << ": " << e.what() << std::endl;
    }
}

// Post the bodies in order on one detached thread.
inline void post_async(std::vector<nlohmann::json> bodies) {
    if (bodies.empty()) return;
    const size_t count = bodies.size();
    try {
        std::thread([url = target_url(), bodies = std::move(bodies)]() {
            for (const auto& body : bodies) post_one(url, body);
        }).detach();
    } catch (const std::exception& e) {
        std::cerr << "⚠️ [dispatch] rag ingest failed to start for " << count
                  << " answer(s): " << e.what() << std::endl;
    }
}

} // namespace rag_ingest
