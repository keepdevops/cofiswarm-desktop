#pragma once
#include "coordinator_routes_includes.h"
#include "coordinator_context.h"
#include "session_store.h"
#include "modes/mode.h"
#include <string>
#include <unordered_set>
#include <vector>

struct DispatchRequest {
    std::string prompt;
    double      temperature      = 0.7;
    bool        has_temperature  = false;  // body named the field; 0 is a real value
    bool        followup         = false;
    bool        quality_pass     = false;
    std::string session_id;
    std::string run_id;
    std::string parent_run_id;
    json        context_policy   = json::object();
    bool        use_rag          = false;
    int         rag_top_k        = 0;
    double      rag_min_score    = -1.0;
    std::unordered_set<std::string> rag_agents;
    std::vector<std::string> rag_sources;  // scope retrieval to these source_paths
    std::string effective_prompt;
    json        compaction       = json::object();
    double      kv_pressure      = 0.0;  // 0–1; sent by frontend from kvReadings
    bool        rag_rerank       = false;
    bool        save_to_rag      = true;  // per-session opt-out of RAG ingest
    bool        use_lessons      = false; // lessons from earlier accepted runs
    // Answered with earlier context or as a quality pass (is_followup_run), set by the
    // route after continue_session; not the request's followup flag. Gets no lessons.
    bool        followup_run     = false;
};

struct RagResult {
    std::string rag_block;      // recalled text for the agents, never part of the prompt
    std::string lessons_block;  // lessons for the same agents; goes before rag_block
    json        rag_meta = json::object();  // "lessons": [run_id] when lessons were asked for

    /** What the agents get in front of the prompt: lessons, then recalled answers. */
    std::string agent_block() const { return lessons_block + rag_block; }
};

DispatchRequest dispatch_parse_request(const json& body);

// Retrieves for req.prompt and renders what fits beside req.effective_prompt in the
// smallest of `agents` that will get it: lessons first (use_lessons), then RAG hits
// (use_rag) in the room the lessons leave. Never throws: a failure is logged and
// reported in rag_meta, and the run goes on without recall.
RagResult dispatch_build_rag(const DispatchRequest& req, CoordinatorState& st,
                             const std::vector<Agent>& agents, const std::string& mode,
                             const json& mode_cfg);

// dispatch_write_history is defined inline in coordinator_routes_dispatch_history.h
