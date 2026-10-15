#pragma once

// Map a roster "model" field onto a GET /api/models catalogue entry.
// JSON may store a catalogue name (no '/') or a recipe path. Configure
// looks up the scan when the expanded path is missing, so a Q5_K_M
// recipe still launches on a host that only has the Q4 of the same family.

#include "json.hpp"

#include <algorithm>
#include <cctype>
#include <cstring>
#include <string>
#include <vector>

inline std::string proxy_catalog_lower(std::string s) {
    for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

inline std::string proxy_catalog_stem(std::string p) {
    const auto slash = p.find_last_of("/\\");
    if (slash != std::string::npos) p = p.substr(slash + 1);
    if (p.size() > 5 && proxy_catalog_lower(p.substr(p.size() - 5)) == ".gguf")
        p.resize(p.size() - 5);
    return p;
}

inline std::string proxy_catalog_family(std::string name) {
    name = proxy_catalog_lower(std::move(name));
    static const char* kTails[] = {
        "-q2_k_s", "-q2_k_m", "-q3_k_s", "-q3_k_m", "-q3_k_l",
        "-q4_k_s", "-q4_k_m", "-q5_k_s", "-q5_k_m", "-q6_k", "-q8_0",
        "-f16", "-f32", "-bf16", "-4bit", "-8bit", nullptr
    };
    for (int i = 0; kTails[i]; ++i) {
        const size_t n = std::strlen(kTails[i]);
        if (name.size() > n && name.compare(name.size() - n, n, kTails[i]) == 0)
            return name.substr(0, name.size() - n);
    }
    return name;
}

// Empty = no unique catalogue hit. Caller keeps the expanded path so
// existing "file not found" validation still fires.
inline std::string proxy_catalog_resolve(const nlohmann::json& catalog,
                                         const std::string& raw,
                                         const std::string& expanded) {
    const bool bare = raw.find('/') == std::string::npos;
    const std::string key = proxy_catalog_stem(bare ? raw
        : (expanded.empty() ? raw : expanded));
    if (key.empty() || !catalog.is_array()) return {};
    const std::string key_l = proxy_catalog_lower(key);
    const std::string fam = proxy_catalog_family(key);
    const bool gguf_req = proxy_catalog_lower(raw).find(".gguf") != std::string::npos
        || proxy_catalog_lower(expanded).find(".gguf") != std::string::npos;

    std::string exact, exact_ci;
    std::vector<std::string> family_hits;
    for (const auto& m : catalog) {
        if (!m.is_object()) continue;
        if (gguf_req && m.value("backend", "") != "llama") continue;
        const std::string name = m.value("name", "");
        const std::string path = m.value("path", "");
        if (path.empty()) continue;
        if (name == key) exact = path;
        if (proxy_catalog_lower(name) == key_l && exact_ci.empty()) exact_ci = path;
        if (proxy_catalog_family(name) == fam
            && std::find(family_hits.begin(), family_hits.end(), path) == family_hits.end())
            family_hits.push_back(path);
    }
    if (!exact.empty()) return exact;
    if (!exact_ci.empty()) return exact_ci;
    if (family_hits.size() == 1) return family_hits[0];
    return {};
}
