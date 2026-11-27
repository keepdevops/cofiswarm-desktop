#pragma once
// Which history entries may become a lesson, the text a lesson is taken from, and
// who writes it. Pure: the caller holds st.history_mutex for check() and reads the
// roster and the modes itself.
//
// A run may become a lesson only when the user upvoted it (D10: never a test verdict)
// and it can stand alone (D8; task 9 rulings 2-4). Each refusal is a 409 with its
// own reason.

#include "graph_verdict.h"
#include "json.hpp"
#include "modes/mode.h"
#include "run_entry_keys.h"
#include "run_outcome.h"

#include <cstddef>
#include <functional>
#include <string>
#include <vector>

namespace lesson_eligible {

inline constexpr const char* kOld = "the run was made before lessons existed";
inline constexpr const char* kNotUp = "the run has no upvote from the user";
inline constexpr const char* kFollowup = "the run is a follow-up or a quality pass";
inline constexpr const char* kStopped = "the run was stopped";
inline constexpr const char* kNotSaved = "Save answers was off for the run";
inline constexpr const char* kSession = "the run is part of a longer session";
inline constexpr const char* kNoPrompt = "the run has no prompt";
inline constexpr const char* kNoAnswer = "the run has no answer to learn from";
inline constexpr const char* kBare = "the answer is a bare verdict";

struct Found {
    int status = 404;    // 200, 404 or 409
    std::string reason;  // why not, for 404/409
    size_t index = 0;    // the entry, when found
    std::string answer;  // answer_text() of it, when 200
};

inline bool engine_failure(const std::string& text, const std::string& agent) {
    return modes::is_error_response(text, agent) || text.rfind("[inproc error]", 0) == 0;
}

/** `_final` when the entry has one, else its agents' outputs: never `_shown`.
 *  Engine failures and blank outputs are left out, and bare verdicts unless they are
 *  all there is (then the first, so check() refuses it as one). */
inline std::string answer_text(const nlohmann::json& entry) {
    if (!entry.is_object()) return "";
    const auto fin = entry.find("_final");
    if (fin != entry.end() && fin->is_string()) return fin->get<std::string>();
    std::vector<std::string> bare, kept;
    const nlohmann::json outputs = entry_agent_outputs(entry);
    for (auto it = outputs.begin(); it != outputs.end(); ++it) {
        const std::string& text = it.value().get_ref<const std::string&>();
        if (graph_verdict::is_blank(text) || engine_failure(text, it.key())) continue;
        if (graph_verdict::is_bare(text)) bare.push_back(text);
        else kept.push_back(outputs.size() == 1 ? text : it.key() + ":\n" + text);
    }
    if (kept.empty()) return bare.empty() ? "" : bare.front();
    std::string out;
    for (const auto& k : kept) out += (out.empty() ? "" : "\n\n") + k;
    return out;
}

inline bool is_user_upvote(const nlohmann::json& entry) {
    if (run_outcome::verdict_of(entry) != "up") return false;
    const auto& o = entry.at(run_outcome::kKey);
    const auto by = o.find("source");
    return by != o.end() && *by == "user";
}

inline bool flag(const nlohmann::json& e, const char* key, bool value) {
    const auto it = e.find(key);
    return it != e.end() && it->is_boolean() && it->get<bool>() == value;
}

inline Found check(const std::vector<nlohmann::json>& history, const std::string& run_id) {
    Found f;
    size_t i = 0;
    for (; i < history.size(); ++i) {
        const auto& e = history[i];
        if (!e.is_object()) continue;
        const auto id = e.find("_run_id");
        if (id != e.end() && *id == run_id) break;
    }
    if (i == history.size()) {
        f.reason = "unknown run_id";
        return f;
    }
    f.index = i;
    f.status = 409;
    const auto& e = history[i];
    const std::string session = e.contains("_session_id") && e["_session_id"].is_string()
                                    ? e["_session_id"].get<std::string>() : "";
    bool earlier = false;
    for (size_t k = 0; k < i && !session.empty() && !earlier; ++k)
        earlier = history[k].is_object() && history[k].value("_session_id", nlohmann::json()) == session;
    const std::string prompt = e.contains("prompt") && e["prompt"].is_string() ? e["prompt"].get<std::string>() : "";
    if (!e.contains("_followup")) f.reason = kOld;
    else if (!is_user_upvote(e)) f.reason = kNotUp;
    else if (!flag(e, "_followup", false)) f.reason = kFollowup;
    else if (flag(e, "_stopped", true)) f.reason = kStopped;
    else if (flag(e, "_save_to_rag", false)) f.reason = kNotSaved;
    else if (earlier) f.reason = kSession;
    else if (graph_verdict::is_blank(prompt)) f.reason = kNoPrompt;
    if (!f.reason.empty()) return f;
    f.answer = answer_text(e);
    if (graph_verdict::is_blank(f.answer)) f.reason = kNoAnswer;
    else if (graph_verdict::is_bare(f.answer)) f.reason = kBare;
    if (!f.reason.empty()) return f;
    f.status = 200;
    return f;
}

struct Writer {
    std::string name;  // empty: no live agent
    std::string why;   // which step picked it, for the log
};

/** D4, as extended for runs that record no agents (Python modes): the configured
 *  writer (coordinator.lessons.agent), else the mode's synthesizer, else the first
 *  roster agent that answered in the run, else the first of `answering` (the mode's
 *  answering agents, recall_cap::recipients: never its classifier or reducer). Each
 *  only when on the roster and live. */
inline Writer pick_writer(const std::string& configured, const std::string& synthesizer,
                          const nlohmann::json& entry, const std::vector<std::string>& roster,
                          const std::vector<std::string>& answering,
                          const std::function<bool(const std::string&)>& live) {
    auto usable = [&](const std::string& name) {
        if (name.empty()) return false;
        for (const auto& r : roster)
            if (r == name) return live(name);
        return false;
    };
    if (usable(configured)) return {configured, "coordinator.lessons.agent"};
    if (usable(synthesizer)) return {synthesizer, "the mode's synthesizer"};
    const nlohmann::json outputs = entry_agent_outputs(entry);
    for (const auto& name : roster)
        if (outputs.contains(name) && live(name)) return {name, "the first live agent that ran the run"};
    for (const auto& name : answering)
        if (usable(name)) return {name, "the first live answering agent on the roster"};
    return {};
}

}  // namespace lesson_eligible
