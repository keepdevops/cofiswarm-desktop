#pragma once
// Sampling filters sent with every chat request, whatever the engine.
//
// llama-server filters the next-token distribution by default (top_k 40,
// top_p 0.95, min_p 0.05) before sampling at the agent's temperature;
// mlx_lm.server and vLLM apply none, so their agents sampled from the whole
// vocabulary. At the coordinator's default 0.7 a 4-bit Llama-3.2-1B on MLX
// collapsed into one repeated word (252 of 291 words); with these filters it
// stayed coherent. Sending them explicitly gives every engine the same
// sampling and stops llama agents depending on llama-server's defaults.
// Mirrored in orchestration/orchestrate/sampling_filters.py; keep in step.

#include "json.hpp"

namespace sampling_filters {

inline constexpr int    kTopK = 40;
inline constexpr double kTopP = 0.95;
inline constexpr double kMinP = 0.05;

// Adds the filters to an OpenAI-style request body. Keys already set win.
inline void apply(nlohmann::json& body) {
    if (!body.contains("top_k")) body["top_k"] = kTopK;
    if (!body.contains("top_p")) body["top_p"] = kTopP;
    if (!body.contains("min_p")) body["min_p"] = kMinP;
}

}  // namespace sampling_filters
