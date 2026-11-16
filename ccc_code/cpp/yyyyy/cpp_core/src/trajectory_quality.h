#pragma once
// Trajectory quality scorer for distillation export.
// Combines TES, fidelity, importance and RAG into a 0–1 signal.

#include <algorithm>

namespace trajectory_quality {

struct QualityFactors {
    double tes             = 0.0;
    double fidelity_ratio  = 1.0;
    double avg_importance  = 0.5;
    double rag_hit_rate    = 0.0;
    bool   any_overrun     = false;
};

/// Weighted quality score 0–1. Returns -1 if no meaningful data.
inline double compute(const QualityFactors& f) {
    if (f.tes <= 0.0 && f.avg_importance <= 0.0) return -1.0;

    double overrun_penalty = f.any_overrun ? 0.10 : 0.0;

    double score = f.tes           * 0.35
                 + f.fidelity_ratio * 0.20
                 + f.avg_importance * 0.20
                 + f.rag_hit_rate   * 0.10
                 - overrun_penalty;

    return std::max(0.0, std::min(1.0, score));
}

} // namespace trajectory_quality
