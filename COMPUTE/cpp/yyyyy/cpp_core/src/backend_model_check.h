#pragma once
// Whether a backend can load a model, judged from the path alone. The rule the
// UI used to carry (backendModelCheck.js) lives here so the proxy refuses a
// mismatched roster at configure time, once, for every client.
//  - mlx and vllm load a model directory: a .gguf is refused.
//  - llama loads a .gguf file: a directory is refused.
// A bare catalogue name ("Phi-4-mini") has no '/', is resolved later by the
// proxy, and is never judged. Neither are unknown or unset backends.
// Pure: no I/O.

#include <algorithm>
#include <cctype>
#include <string>

#include "json.hpp"

namespace backend_model_check {

inline bool is_gguf(const std::string& model) {
    static const std::string ext = ".gguf";
    if (model.size() < ext.size()) return false;
    return std::equal(ext.rbegin(), ext.rend(), model.rbegin(), [](char e, char c) {
        return e == std::tolower(static_cast<unsigned char>(c));
    });
}

// `backend`, else `engine`, else "" (a backend-less agent is left to the proxy,
// which infers it from the model at configure time).
inline std::string effective_backend(const nlohmann::json& agent) {
    for (const char* key : {"backend", "engine"}) {
        if (agent.is_object() && agent.contains(key) && agent[key].is_string() &&
            !agent[key].get<std::string>().empty()) {
            return agent[key].get<std::string>();
        }
    }
    return "";
}

// The reason `backend` cannot load `model`, or "" when it can (or can't be told).
inline std::string problem(const std::string& backend, const std::string& model) {
    if (model.find('/') == std::string::npos) return "";
    if (backend == "mlx" && is_gguf(model)) return "MLX loads a model directory, not a .gguf file.";
    if (backend == "vllm" && is_gguf(model)) return "vLLM loads a model directory, not a .gguf file.";
    if (backend == "llama" && !is_gguf(model)) {
        return "llama.cpp loads a .gguf file, not a model directory.";
    }
    return "";
}

// [{agent, field:"model", message}], one per failing agent, in roster order.
// Entries that are not objects or lack a string name/model are skipped: the
// proxy's own type checks report those.
inline nlohmann::json roster_problems(const nlohmann::json& agents) {
    nlohmann::json out = nlohmann::json::array();
    if (!agents.is_array()) return out;
    for (const auto& a : agents) {
        if (!a.is_object()) continue;
        if (!a.contains("name") || !a["name"].is_string()) continue;
        if (!a.contains("model") || !a["model"].is_string()) continue;
        std::string msg = problem(effective_backend(a), a["model"].get<std::string>());
        if (msg.empty()) continue;
        out.push_back({{"agent", a["name"]}, {"field", "model"}, {"message", msg}});
    }
    return out;
}

}  // namespace backend_model_check
