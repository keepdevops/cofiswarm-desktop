#pragma once
// RL Trajectory Logger — central per-run record for the distillation pipeline.
// Collects agent outputs, token accounting, context ops, RAG and contracts
// into a complete trajectory bundle.

#include "trajectory_quality.h"
#include "json.hpp"
#include <algorithm>
#include <deque>
#include <map>
#include <mutex>
#include <string>

namespace rl_traj {

struct Trajectory {
    // Identity
    std::string session_id, run_id, mode;
    std::string prompt;
    long long   timestamp_ms = 0;

    // Agent outputs + importance
    std::map<std::string, std::string> agent_outputs;
    std::map<std::string, double>      importance_scores;

    // Token accounting
    int    tokens_consumed = 0;
    int    budget          = 0;
    double tes             = 0.0;

    // Context gate
    bool   gate_triggered  = false;
    double fidelity_ratio  = 1.0;

    // KV state
    bool   kv_auto_cleared     = false;
    double kv_pressure_before  = 0.0;
    double kv_pressure_after   = 0.0;

    // RAG
    nlohmann::json rag_hits    = nlohmann::json::array();
    double         rag_hit_rate = 0.0;

    // Contracts
    nlohmann::json contracts   = nlohmann::json::array();
    bool           any_overrun = false;

    // Computed quality score for distillation filtering (-1 = unscored)
    double quality_score = -1.0;

    nlohmann::json to_json() const {
        return {
            {"session_id",        session_id},
            {"run_id",            run_id},
            {"mode",              mode},
            {"prompt",            prompt},
            {"timestamp_ms",      timestamp_ms},
            {"tokens_consumed",   tokens_consumed},
            {"budget",            budget},
            {"tes",               tes},
            {"gate_triggered",    gate_triggered},
            {"fidelity_ratio",    fidelity_ratio},
            {"kv_auto_cleared",   kv_auto_cleared},
            {"kv_pressure_before", kv_pressure_before},
            {"kv_pressure_after",  kv_pressure_after},
            {"rag_hit_rate",      rag_hit_rate},
            {"rag_hits",          rag_hits},
            {"contracts",         contracts},
            {"any_overrun",       any_overrun},
            {"quality_score",    quality_score},
            {"importance_scores", [&]() {
                nlohmann::json j = nlohmann::json::object();
                for (const auto& [k, v] : importance_scores) j[k] = v;
                return j;
            }()},
            {"agent_outputs", [&]() {
                nlohmann::json j = nlohmann::json::object();
                for (const auto& [k, v] : agent_outputs) j[k] = v;
                return j;
            }()},
        };
    }
};

namespace detail {
inline std::deque<Trajectory>& buf() { static std::deque<Trajectory> b; return b; }
inline std::mutex& mu() { static std::mutex m; return m; }
constexpr size_t MAX = 2000;
} // namespace detail

inline void record(Trajectory t) {
    // Compute quality score before inserting
    trajectory_quality::QualityFactors qf;
    qf.tes              = t.tes;
    qf.fidelity_ratio   = t.fidelity_ratio;
    qf.rag_hit_rate     = t.rag_hit_rate;
    qf.any_overrun      = t.any_overrun;
    if (!t.importance_scores.empty()) {
        double s = 0.0;
        for (const auto& [k, v] : t.importance_scores) s += v;
        qf.avg_importance = s / t.importance_scores.size();
    }
    t.quality_score = trajectory_quality::compute(qf);
    std::lock_guard<std::mutex> lk(detail::mu());
    if (detail::buf().size() >= detail::MAX) detail::buf().pop_front();
    detail::buf().push_back(std::move(t));
}

inline nlohmann::json snapshot(const std::string& session_id = "") {
    std::lock_guard<std::mutex> lk(detail::mu());
    auto arr = nlohmann::json::array();
    for (auto it = detail::buf().rbegin(); it != detail::buf().rend(); ++it) {
        if (!session_id.empty() && it->session_id != session_id) continue;
        arr.push_back(it->to_json());
    }
    return arr;
}

} // namespace rl_traj
