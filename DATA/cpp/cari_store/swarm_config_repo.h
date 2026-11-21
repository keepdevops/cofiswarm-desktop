#pragma once
// SwarmConfigRepo — persistence for swarm-config.json, its active copy and
// the per-file config sources it is assembled from (data layer, header-only).
//
// Format (unchanged): nlohmann dump(2), no trailing newline. Writes are atomic:
// temp file, fsync, rename. Imports nothing from UI / COMPUTE.

#include "json.hpp"

#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iostream>
#include <iterator>
#include <string>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

namespace cari_store {

class SwarmConfigRepo {
public:
    using json = nlohmann::json;
    static constexpr const char* kFilename = "swarm-config.json";

    explicit SwarmConfigRepo(std::string path) : path_(std::move(path)) {}

    /// <proj>/swarm-config.json, the deployed (source) config.
    static SwarmConfigRepo in_project(const std::string& proj) {
        return SwarmConfigRepo(proj + "/" + kFilename);
    }

    /// The requested config if readable, else ./swarm-config.json. Logs each step.
    static bool resolve(const std::string& requested, std::string& resolved) {
        if (SwarmConfigRepo(requested).exists()) {
            resolved = requested;
            return true;
        }
        std::cerr << "⚠️  Could not open swarm config: " << requested << std::endl;
        if (requested != kFilename && SwarmConfigRepo(kFilename).exists()) {
            std::cerr << "   Using local " << kFilename << " instead." << std::endl;
            resolved = kFilename;
            return true;
        }
        std::cerr << "❌ No swarm config found. Generate one: "
                  << "python3 ccc_scripts/build_swarm_config.py" << std::endl;
        return false;
    }

    const std::string& path() const { return path_; }

    bool exists() const {
        std::ifstream f(path_);
        return f.good();
    }

    /// Size + mtime, for callers that cache a parsed roster.
    bool identity(std::uintmax_t& size, std::filesystem::file_time_type& mtime) const {
        std::error_code ec;
        if (!std::filesystem::exists(path_, ec)) return false;
        size = std::filesystem::file_size(path_, ec);
        if (ec) return false;
        mtime = std::filesystem::last_write_time(path_, ec);
        return !ec;
    }

    /// Exact file text; false (logged) if unreadable or not a JSON object.
    bool read_text(std::string& out) const {
        std::ifstream in(path_);
        if (!in.is_open()) {
            std::cerr << "❌ [persist] cannot read " << path_ << std::endl;
            return false;
        }
        std::string text{std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
        json doc;
        if (!parse(text, doc)) return false;
        out = std::move(text);
        return true;
    }

    /// Parsed document; false (logged) if unreadable, not JSON, or not an object.
    bool read(json& doc) const {
        std::string text;
        if (!read_text(text)) return false;
        return parse(text, doc);
    }

    /// The agents array (empty if absent). False only when the file is unusable.
    bool agents(json& out) const {
        json doc;
        if (!read(doc)) return false;
        out = doc.contains("agents") && doc["agents"].is_array() ? doc["agents"] : json::array();
        return true;
    }

    /// Validate and replace the whole document atomically.
    /// Holds swarm-config.json.lock for the write.
    bool write(const json& doc) const {
        Exclusive lock(path_);
        if (!lock) return false;
        return store(doc);
    }

    /// Apply `edit` to agent `name`, or to a new {name} row appended at the end.
    /// The read and the write share one lock.
    bool upsert_agent(const std::string& name, const std::function<void(json&)>& edit) const {
        Exclusive lock(path_);
        if (!lock) return false;
        json doc;
        if (!read(doc)) return false;
        if (!doc.contains("agents") || !doc["agents"].is_array()) doc["agents"] = json::array();
        for (auto& a : doc["agents"]) {
            if (a.is_object() && a.value("name", std::string()) == name) {
                edit(a);
                return store(doc);
            }
        }
        json row = {{"name", name}};
        edit(row);
        doc["agents"].push_back(std::move(row));
        return store(doc);
    }

    /// Swap the agents array, keeping every other section.
    bool replace_agents(const json& agents) const {
        Exclusive lock(path_);
        if (!lock) return false;
        json doc;
        if (!read(doc)) return false;
        doc["agents"] = agents;
        return store(doc);
    }

    /// Set coordinator.modes and coordinator.presets; empty presets drop the key.
    bool set_modes_presets(const json& modes, const json& presets) const {
        Exclusive lock(path_);
        if (!lock) return false;
        json doc;
        if (!read(doc)) return false;
        if (!doc.contains("coordinator") || !doc["coordinator"].is_object())
            doc["coordinator"] = json::object();
        doc["coordinator"]["modes"] = modes;
        if (!presets.empty()) doc["coordinator"]["presets"] = presets;
        else doc["coordinator"].erase("presets");
        return store(doc);
    }

private:
    std::string path_;

    // Validate and replace. Caller holds the lock; write() takes it itself.
    bool store(const json& doc) const {
        if (!valid(doc)) return false;
        return atomic_replace(path_, doc.dump(2));
    }

    // Exclusive flock on path_.lock. The data file itself is replaced by
    // rename, so the lock has to be a sibling inode that is never replaced.
    class Exclusive {
    public:
        explicit Exclusive(const std::string& path) : path_(path) { ok_ = acquire(); }
        ~Exclusive() { release(); }
        Exclusive(const Exclusive&) = delete;
        Exclusive& operator=(const Exclusive&) = delete;
        explicit operator bool() const { return ok_; }

    private:
        std::string path_;
        int fd_ = -1;
        bool ok_ = false;

        bool acquire() {
            if (path_.empty()) {
                std::cerr << "❌ [persist] cannot lock an empty path" << std::endl;
                return false;
            }
            namespace fs = std::filesystem;
            const fs::path target(path_);
            const fs::path dir = target.has_parent_path() ? target.parent_path() : fs::path(".");
            std::error_code ec;
            fs::create_directories(dir, ec);
            if (ec) {
                std::cerr << "❌ [persist] cannot create " << dir.string()
                          << " for the lock: " << ec.message() << std::endl;
                return false;
            }
            const std::string lock = path_ + ".lock";
            fd_ = ::open(lock.c_str(), O_CREAT | O_RDWR, 0644);
            if (fd_ < 0) {
                std::cerr << "❌ [persist] cannot open " << lock << ": "
                          << std::strerror(errno) << std::endl;
                return false;
            }
            if (::flock(fd_, LOCK_EX) != 0) {
                std::cerr << "❌ [persist] cannot lock " << lock << ": "
                          << std::strerror(errno) << std::endl;
                ::close(fd_);
                fd_ = -1;
                return false;
            }
            return true;
        }

        void release() {
            if (fd_ < 0) return;
            if (::flock(fd_, LOCK_UN) != 0)
                std::cerr << "❌ [persist] cannot unlock " << path_ << ".lock: "
                          << std::strerror(errno) << std::endl;
            ::close(fd_);
            fd_ = -1;
        }
    };

    bool parse(const std::string& text, json& doc) const {
        try {
            doc = json::parse(text);
        } catch (const std::exception& e) {
            std::cerr << "❌ [persist] parse failed (" << path_ << "): " << e.what() << std::endl;
            return false;
        }
        if (!doc.is_object()) {
            std::cerr << "❌ [persist] " << path_ << " is not a JSON object" << std::endl;
            return false;
        }
        return true;
    }

    // Schema: an object; `agents`, when present, is an array of objects.
    bool valid(const json& doc) const {
        bool ok = doc.is_object();
        if (ok && doc.contains("agents")) {
            ok = doc["agents"].is_array();
            for (const auto& a : ok ? doc["agents"] : json::array()) ok = ok && a.is_object();
        }
        if (!ok)
            std::cerr << "❌ [persist] refusing to write " << path_
                      << ": not an object with an array of agent objects" << std::endl;
        return ok;
    }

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
            std::cerr << "❌ [persist] cannot create temp file for " << path << ": "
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
            std::cerr << "❌ [persist] cannot write " << path << ": " << std::strerror(err) << std::endl;
            ::unlink(tmp.data());
        }
        return ok;
    }
};

}  // namespace cari_store
