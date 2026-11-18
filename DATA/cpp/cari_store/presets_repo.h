#pragma once
// PresetsRepo — persistence for presets/<name>.json (data layer, header-only).
//
// Format (unchanged): one bundle per file, nlohmann dump(2) plus a trailing
// newline; the file stem is the preset name. Writes are atomic: temp file,
// fsync, rename. Imports nothing from UI / COMPUTE.

#include "json.hpp"

#include <cerrno>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

namespace cari_store {

class PresetsRepo {
public:
    using json = nlohmann::json;
    static constexpr const char* kDirname = "presets";

    explicit PresetsRepo(std::string dir) : dir_(std::move(dir)) {}

    /// presets/ next to the given config file.
    static PresetsRepo beside_config(const std::string& config_path) {
        std::filesystem::path p(config_path);
        const auto parent = p.has_parent_path() ? p.parent_path() : std::filesystem::path(".");
        return PresetsRepo((parent / kDirname).string());
    }

    /// The name itself, or "" if it would escape the directory.
    static std::string safe_filename(const std::string& name) {
        if (name.empty() || name == "." || name == "..") return "";
        for (char c : name)
            if (c == '/' || c == '\\' || c == '\0') return "";
        return name;
    }

    const std::string& dir() const { return dir_; }

    /// presets/<name>.json, or "" (logged) for an unsafe name.
    std::string path_for(const std::string& name) const {
        const std::string fname = safe_filename(name);
        if (fname.empty()) {
            std::cerr << "❌ [presets-dir] unsafe preset name rejected: '" << name << "'" << std::endl;
            return "";
        }
        return (std::filesystem::path(dir_) / (fname + ".json")).string();
    }

    /// Validate and write one bundle atomically.
    bool put(const std::string& name, const json& bundle) const {
        const std::string path = path_for(name);
        if (path.empty()) return false;
        if (!bundle.is_object()) {
            std::cerr << "❌ [presets-dir] refusing to write a non-object preset to " << path << std::endl;
            return false;
        }
        std::error_code ec;
        std::filesystem::create_directories(dir_, ec);
        if (ec) {
            std::cerr << "❌ [presets-dir] cannot create " << dir_ << ": " << ec.message() << std::endl;
            return false;
        }
        if (!atomic_replace(path, bundle.dump(2) + "\n")) return false;
        std::cout << "💾 [presets-dir] wrote " << path << std::endl;
        return true;
    }

    /// Remove one preset. A missing file is success.
    bool remove(const std::string& name) const {
        const std::string path = path_for(name);
        if (path.empty()) return false;
        std::error_code ec;
        std::filesystem::remove(path, ec);
        if (ec) {
            std::cerr << "❌ [presets-dir] cannot remove " << path << ": " << ec.message() << std::endl;
            return false;
        }
        return true;
    }

    /// Load every presets/*.json into `presets` keyed by stem (files win).
    /// Bad files are logged and skipped. Returns the count loaded.
    int load_into(json& presets) const {
        std::error_code ec;
        if (!std::filesystem::exists(dir_, ec)) return 0;
        int n = 0;
        for (const auto& entry : std::filesystem::directory_iterator(dir_, ec)) {
            if (!entry.is_regular_file() || entry.path().extension() != ".json") continue;
            std::ifstream in(entry.path());
            if (!in.is_open()) {
                std::cerr << "❌ [presets-dir] cannot read " << entry.path().string() << std::endl;
                continue;
            }
            try {
                json bundle = json::parse(in);
                if (!bundle.is_object()) {
                    std::cerr << "❌ [presets-dir] " << entry.path().string()
                              << " is not a JSON object" << std::endl;
                    continue;
                }
                presets[entry.path().stem().string()] = std::move(bundle);
                ++n;
            } catch (const std::exception& e) {
                std::cerr << "❌ [presets-dir] bad JSON in " << entry.path().string()
                          << ": " << e.what() << std::endl;
            }
        }
        if (ec)
            std::cerr << "❌ [presets-dir] cannot scan " << dir_ << ": " << ec.message() << std::endl;
        if (n > 0)
            std::cout << "🎛️  [presets-dir] loaded " << n << " preset file(s) from " << dir_ << std::endl;
        return n;
    }

private:
    std::string dir_;

    // Temp file beside the target, fsync, rename. Keeps the target's mode.
    static bool atomic_replace(const std::string& path, const std::string& text) {
        namespace fs = std::filesystem;
        const fs::path target(path);
        const fs::path dir = target.has_parent_path() ? target.parent_path() : fs::path(".");
        mode_t mode = 0644;
        struct stat st {};
        if (::stat(path.c_str(), &st) == 0) mode = st.st_mode & 0777;
        const std::string tmpl = (dir / ("." + target.filename().string() + ".XXXXXX")).string();
        std::vector<char> tmp(tmpl.begin(), tmpl.end());
        tmp.push_back('\0');
        const int fd = ::mkstemp(tmp.data());
        if (fd < 0) {
            std::cerr << "❌ [presets-dir] cannot create temp file for " << path << ": "
                      << std::strerror(errno) << std::endl;
            return false;
        }
        bool ok = true;
        int err = 0;
        const char* p = text.data();
        size_t left = text.size();
        while (ok && left > 0) {
            const ssize_t n = ::write(fd, p, left);
            if (n < 0 && errno == EINTR) continue;
            if (n < 0) { ok = false; err = errno; break; }
            p += n;
            left -= static_cast<size_t>(n);
        }
        if (ok && ::fchmod(fd, mode) != 0) { ok = false; err = errno; }
        if (ok && ::fsync(fd) != 0) { ok = false; err = errno; }
        if (::close(fd) != 0 && ok) { ok = false; err = errno; }
        if (ok && std::rename(tmp.data(), path.c_str()) != 0) { ok = false; err = errno; }
        if (!ok) {
            std::cerr << "❌ [presets-dir] cannot write " << path << ": " << std::strerror(err) << std::endl;
            ::unlink(tmp.data());
        }
        return ok;
    }
};

}  // namespace cari_store
