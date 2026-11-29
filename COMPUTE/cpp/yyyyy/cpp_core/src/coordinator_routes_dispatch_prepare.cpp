#include "coordinator_routes_dispatch_prepare.h"
#include "coordinator_routes_dispatch_history.h"
#include "rag_client.h"
#include "rag_config.h"
#include "rag_rerank.h"
#include "rag_trajectory.h"
#include "lesson_recall.h"
#include "recall_cap.h"
#include "session_context.h"
#include "session_store.h"
#include <chrono>
#include <functional>
#include <iostream>
#include <optional>
#include <unordered_set>

namespace {
// Absent or null takes the default, as stream_parse::check_fields accepts it.
template <typename T>
T optional_field(const json& body, const char* key, T fallback) {
    const auto it = body.find(key);
    return it == body.end() || it->is_null() ? fallback : it->get<T>();
}
json unavailable() {
    return {{"requested", true}, {"used", false}, {"reason", recall_cap::kUnavailable}};
}

// Who gets recalled text and how much of it fits, worked out once for lessons and hits.
struct Room {
    std::vector<const Agent*> recipients;
    size_t chars = 0;
};
using RoomFn = std::function<const Room&()>;

Room room_for(const DispatchRequest& req, const std::vector<Agent>& agents,
              const std::string& mode, const json& mode_cfg) {
    Room r;
    r.recipients = recall_cap::recipients(agents, mode, mode_cfg, req.rag_agents);
    if (r.recipients.empty()) {
        std::cerr << "[rag] nobody to recall for: " << agents.size() << " agent(s), rag_agents:";
        for (const auto& n : req.rag_agents) std::cerr << ' ' << n;
        std::cerr << std::endl;
        return r;
    }
    r.chars = recall_cap::max_chars(r.recipients, req.effective_prompt);
    return r;
}

// Lessons go first, so they are sized to the whole room. A follow-up or quality
// pass is never searched: its prompt ("make it shorter") would match nothing useful.
lesson_recall::Result recall_lessons(const DispatchRequest& req, const RoomFn& room) {
    lesson_recall::Ask ask;
    ask.use_lessons  = req.use_lessons;
    ask.followup     = req.followup_run;  // a follow-up of a session with no run stands alone
    ask.quality_pass = req.quality_pass;
    if (ask.use_lessons && !ask.followup && !ask.quality_pass) {
        ask.nobody = room().recipients.empty();
        ask.room   = room().chars;
    }
    return lesson_recall::for_run(ask, req.prompt);
}

// The RAG hits that fit in the room the lessons left; fills result.rag_block and
// returns the rag meta.
json recall_hits(const DispatchRequest& req, CoordinatorState& st, const RoomFn& room,
                 RagResult& result) {
    rag::Settings rag_s = rag::settings_from_config(st.startup_config);
    if (req.rag_top_k > 0) rag_s.top_k = std::min(req.rag_top_k, 20);
    if (req.rag_min_score >= 0.0 && req.rag_min_score <= 1.0)
        rag_s.min_score = req.rag_min_score;
    rag_s.sources = req.rag_sources;  // scope retrieval to user-picked documents

    if (!rag_s.enabled)
        return {{"requested", true}, {"used", false},
                {"reason", "rag.enabled is false in coordinator config"}};

    bool failed = false;
    auto hits = rag::retrieve(rag_s, req.prompt, &failed);
    if (failed) return unavailable();

    json sources = json::array();
    if (req.rag_rerank && !hits.empty()) {
        auto scored = rag_rerank::rerank(req.prompt, hits);
        std::vector<rag::Hit> reordered;
        reordered.reserve(scored.size());
        for (const auto& s : scored) {
            reordered.push_back(s.hit);
            sources.push_back({{"source_path", s.hit.source_path},
                               {"chunk_idx",   s.hit.chunk_idx},
                               {"distance",    s.hit.distance},
                               {"relevance",   s.relevance},
                               {"content",     s.hit.content}});
        }
        hits = std::move(reordered);
    } else {
        for (const auto& h : hits)
            sources.push_back({{"source_path", h.source_path}, {"chunk_idx", h.chunk_idx},
                               {"distance", h.distance}, {"content", h.content}});
    }

    const char* no_block = recall_cap::kNoRoom;
    size_t in_prompt = 0;  // hits the block had room for
    if (!hits.empty()) {
        if (room().recipients.empty()) no_block = recall_cap::kNobody;
        const size_t cap = recall_cap::after_lessons(room().chars, result.lessons_block.size());
        if (cap > 0) result.rag_block = rag::render_context_block(hits, cap, &in_prompt);
    }

    json rag_agents_arr = json::array();
    for (const auto& n : req.rag_agents) rag_agents_arr.push_back(n);

    json meta = {{"requested", true}, {"used", in_prompt > 0},
                 {"top_k", rag_s.top_k}, {"min_score", rag_s.min_score},
                 {"reranked", req.rag_rerank}, {"hits", sources},
                 {"in_prompt", in_prompt}};
    if (!hits.empty() && in_prompt == 0) meta["reason"] = no_block;
    if (!req.rag_sources.empty()) meta["scoped_sources"] = req.rag_sources;
    if (!req.rag_agents.empty()) meta["targeted_agents"] = rag_agents_arr;

    // Record RAG trajectory for distillation pipeline
    if (!hits.empty()) {
        long long now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
        rag_trajectory::Entry traj;
        traj.session_id   = req.session_id;
        traj.run_id       = req.run_id;
        traj.query        = req.prompt;
        traj.hits         = sources;
        traj.reranked     = req.rag_rerank;
        traj.timestamp_ms = now_ms;
        rag_trajectory::record(std::move(traj));
    }
    return meta;
}

// Lessons asked for: the ids actually rendered, and why none were when that is not
// a plain miss. The rag meta exists for them even when use_rag is false.
void note_lessons(json& meta, const DispatchRequest& req, const lesson_recall::Result& lessons) {
    if (!req.use_lessons) return;
    meta["lessons"] = lessons.run_ids;
    if (!lessons.reason.empty()) meta["lessons_reason"] = lessons.reason;
}

RagResult build_rag(const DispatchRequest& req, CoordinatorState& st,
                    const std::vector<Agent>& agents, const std::string& mode,
                    const json& mode_cfg) {
    RagResult result;
    if (!req.use_rag && !req.use_lessons) return result;
    std::optional<Room> room;
    const RoomFn room_once = [&]() -> const Room& {
        if (!room) room = room_for(req, agents, mode, mode_cfg);
        return *room;
    };
    const lesson_recall::Result lessons = recall_lessons(req, room_once);
    result.lessons_block = lessons.block;
    result.rag_meta = req.use_rag ? recall_hits(req, st, room_once, result)
                                  : json{{"requested", false}, {"used", false}};
    note_lessons(result.rag_meta, req, lessons);
    return result;
}
}  // namespace

DispatchRequest dispatch_parse_request(const json& body) {
    DispatchRequest r;
    r.prompt          = body.value("prompt", "");
    r.has_temperature = body.contains("temperature") && body["temperature"].is_number();
    r.temperature     = optional_field(body, "temperature", 0.7);
    r.followup        = optional_field(body, "followup", false);
    r.quality_pass    = optional_field(body, "quality_pass", false);
    r.session_id      = optional_field(body, "session_id", std::string(""));
    r.parent_run_id   = optional_field(body, "parent_run_id", std::string(""));
    r.context_policy  = optional_field(body, "context_policy", json::object());
    r.use_rag         = optional_field(body, "use_rag", false);
    r.rag_top_k       = optional_field(body, "rag_top_k", 0);
    r.rag_min_score   = optional_field(body, "rag_min_score", -1.0);
    r.rag_rerank      = optional_field(body, "rag_rerank", false);
    r.save_to_rag     = optional_field(body, "save_to_rag", true);
    r.use_lessons     = optional_field(body, "use_lessons", false);
    if (body.contains("rag_agents") && body["rag_agents"].is_array()) {
        for (const auto& a : body["rag_agents"])
            if (a.is_string()) r.rag_agents.insert(a.get<std::string>());
    }
    if (body.contains("rag_sources") && body["rag_sources"].is_array()) {
        for (const auto& src : body["rag_sources"])
            if (src.is_string() && !src.get<std::string>().empty())
                r.rag_sources.push_back(src.get<std::string>());
    }
    r.kv_pressure = optional_field(body, "kv_pressure", 0.0);
    if (r.session_id.empty()) r.session_id = session_new_id("sess");
    r.run_id = session_new_id("run");
    return r;
}

RagResult dispatch_build_rag(const DispatchRequest& req, CoordinatorState& st,
                             const std::vector<Agent>& agents, const std::string& mode,
                             const json& mode_cfg) {
    try {
        return build_rag(req, st, agents, mode, mode_cfg);
    } catch (const std::exception& e) {
        std::cerr << "❌ [rag] recall skipped: " << e.what() << std::endl;
        RagResult result;
        result.rag_meta = req.use_rag ? unavailable() : json{{"requested", false}, {"used", false}};
        lesson_recall::Result none;
        none.reason = lesson_recall::kUnavailable;
        note_lessons(result.rag_meta, req, none);
        return result;
    }
}
