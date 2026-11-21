#pragma once
// Smaller-model candidates for auto-tune. Embedding weights are not chat models.

#include "json.hpp"

#include <algorithm>
#include <regex>
#include <string>
#include <vector>

namespace autotune {

inline bool is_embedding_model(const std::string& path) {
    static const std::regex re(R"((^|[/_.-])(embed|embedding|bge|e5|gte|minilm)([/_.-]|$))",
                               std::regex::icase);
    return std::regex_search(path, re);
}

inline double model_bytes(const nlohmann::json& models, const std::string& path) {
    if (!models.is_array()) return 0;
    for (const auto& m : models) {
        if (!m.is_object() || m.value("path", "") != path) continue;
        if (m["size_bytes"].is_number()) return m["size_bytes"].get<double>();
    }
    return 0;
}

// Same backend, strictly smaller, not an embedding model, largest first.
inline std::vector<std::string> smaller_models(const std::string& backend,
                                               const std::string& current,
                                               double current_bytes,
                                               const nlohmann::json& models) {
    struct Cand { std::string path; double bytes; };
    std::vector<Cand> out;
    if (!models.is_array()) return {};
    constexpr double kMinSaving = 0.05 * 1024.0 * 1024.0 * 1024.0;
    for (const auto& m : models) {
        if (!m.is_object()) continue;
        const std::string path = m.value("path", "");
        const std::string be = m.value("backend", "llama");
        if (path.empty() || path == current || be != backend) continue;
        if (is_embedding_model(path)) continue;
        if (!m["size_bytes"].is_number()) continue;
        const double b = m["size_bytes"].get<double>();
        if (!(b < current_bytes - kMinSaving)) continue;
        out.push_back({path, b});
    }
    std::sort(out.begin(), out.end(), [](const Cand& a, const Cand& b) {
        if (a.bytes != b.bytes) return a.bytes > b.bytes;
        return a.path < b.path;
    });
    std::vector<std::string> paths;
    for (const auto& c : out) paths.push_back(c.path);
    return paths;
}

}  // namespace autotune
