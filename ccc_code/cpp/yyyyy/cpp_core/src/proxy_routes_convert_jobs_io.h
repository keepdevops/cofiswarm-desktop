#pragma once
// Inline job persistence helpers — included only by proxy_routes_convert_jobs.cpp.

#include "proxy_routes_convert_jobs.h"
#include "matrix_env.h"
#include "json.hpp"
#include <cstdio>
#include <exception>
#include <fstream>
#include <map>
#include <mutex>
#include <string>

namespace convert_io {

using json = nlohmann::json;

// Jobs live under MATRIX_SLOTS_DIR (set by matrix_env_init before routes).
inline std::string jobs_file() {
    if (g_env.matrix_slots_dir.empty()) {
        std::fprintf(stderr, "convert: slots dir unset; matrix_env_init was not called\n");
        return {};
    }
    return g_env.matrix_slots_dir + "/convert-jobs.json";
}

// Caller must hold convert_jobs_mu.
inline void save_jobs(const std::map<std::string, ConvertJob>& jobs) {
    const std::string path = jobs_file();
    if (path.empty()) return;
    json arr = json::array();
    for (const auto& [id, j] : jobs) {
        arr.push_back({
            {"id",       j.id},
            {"status",   j.status},
            {"step",     j.step},
            {"pct",      j.pct},
            {"output",   j.output},
            {"error",    j.error},
            {"log_path", j.log_path},
        });
    }
    std::string tmp = path + ".tmp";
    std::ofstream f(tmp);
    if (!f.is_open()) {
        std::fprintf(stderr, "convert: cannot write %s\n", tmp.c_str());
        return;
    }
    f << arr.dump();
    f.close();
    if (std::rename(tmp.c_str(), path.c_str()) != 0)
        std::fprintf(stderr, "convert: cannot rename %s to %s\n", tmp.c_str(), path.c_str());
}

inline void load_jobs(std::map<std::string, ConvertJob>& jobs, std::mutex& mu) {
    const std::string path = jobs_file();
    if (path.empty()) return;
    std::ifstream f(path);
    if (!f.is_open()) return;
    try {
        auto arr = json::parse(f);
        std::lock_guard<std::mutex> lk(mu);
        for (const auto& item : arr) {
            ConvertJob j;
            j.id       = item.value("id",       std::string(""));
            j.status   = item.value("status",   std::string("error"));
            j.step     = item.value("step",     std::string(""));
            j.pct      = item.value("pct",      0);
            j.output   = item.value("output",   std::string(""));
            j.error    = item.value("error",    std::string(""));
            j.log_path = item.value("log_path", std::string(""));
            j.pid      = -1;
            if (!j.id.empty()) jobs[j.id] = std::move(j);
        }
    } catch (const std::exception& e) {
        std::fprintf(stderr, "convert: cannot parse %s: %s\n", path.c_str(), e.what());
    }
}

} // namespace convert_io
