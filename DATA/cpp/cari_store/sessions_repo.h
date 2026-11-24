#pragma once
// SessionsRepo — persistence for sessions.json (data layer, header-only).
//
// Format (unchanged): a JSON object keyed by session id, each value
// {id, created_at, updated_at, runs: [...]}, written as nlohmann dump(2) with
// no trailing newline. Writes are atomic: temp file, fsync, rename.
// Imports nothing from UI / COMPUTE; json.hpp is vendored.

#include "json.hpp"

#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

namespace cari_store {

class SessionsRepo {
public:
    static constexpr const char* kFilename = "sessions.json";

    explicit SessionsRepo(std::string path) : path_(std::move(path)) {}

    /// sessions.json beside a config file; a directory config (or a bare
    /// filename) keeps it in the working directory, as the coordinator always has.
    static SessionsRepo beside_config(const std::string& config_path) {
        std::error_code ec;
        if (std::filesystem::is_directory(config_path, ec)) return SessionsRepo(kFilename);
        const std::string dir = config_path.substr(0, config_path.rfind('/') + 1);
        return SessionsRepo(dir + kFilename);
    }

    const std::string& path() const { return path_; }

    /// Load every session into `out`. A missing file is an empty store (true).
    /// A corrupt file is moved aside to <path>.corrupt-<ms> and logged, so the
    /// next save cannot overwrite it; `out` is then empty and this returns false.
    bool load(nlohmann::json& out) const {
        out = nlohmann::json::object();
        std::ifstream in(path_);
        if (!in.is_open()) return true;
        nlohmann::json doc;
        try {
            doc = nlohmann::json::parse(in);
        } catch (const std::exception& e) {
            std::cerr << "❌ [sessions] parse failed (" << path_ << "): " << e.what() << std::endl;
            quarantine();
            return false;
        }
        if (!doc.is_object()) {
            std::cerr << "❌ [sessions] " << path_ << " is not a JSON object" << std::endl;
            quarantine();
            return false;
        }
        warn_malformed(doc);
        out = std::move(doc);
        return true;
    }

    /// Replace the file atomically. Refuses (and logs) a non-object store.
    /// Holds sessions.json.lock for the write so it cannot land in the middle
    /// of another writer's read-modify-write.
    bool save(const nlohmann::json& sessions) const {
        if (!sessions.is_object()) {
            std::cerr << "❌ [sessions] refusing to save a non-object store to " << path_ << std::endl;
            return false;
        }
        Exclusive lock(path_);
        if (!lock) return false;
        return atomic_replace(path_, sessions.dump(2));
    }

private:
    std::string path_;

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
                std::cerr << "❌ [sessions] cannot lock an empty path" << std::endl;
                return false;
            }
            namespace fs = std::filesystem;
            const fs::path target(path_);
            const fs::path dir = target.has_parent_path() ? target.parent_path() : fs::path(".");
            std::error_code ec;
            fs::create_directories(dir, ec);
            if (ec) {
                std::cerr << "❌ [sessions] cannot create " << dir.string()
                          << " for the lock: " << ec.message() << std::endl;
                return false;
            }
            const std::string lock = path_ + ".lock";
            fd_ = ::open(lock.c_str(), O_CREAT | O_RDWR, 0644);
            if (fd_ < 0) {
                std::cerr << "❌ [sessions] cannot open " << lock << ": "
                          << std::strerror(errno) << std::endl;
                return false;
            }
            if (::flock(fd_, LOCK_EX) != 0) {
                std::cerr << "❌ [sessions] cannot lock " << lock << ": "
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
                std::cerr << "❌ [sessions] cannot unlock " << path_ << ".lock: "
                          << std::strerror(errno) << std::endl;
            ::close(fd_);
            fd_ = -1;
        }
    };

    // Shape check: logs, never drops a session (losing history is worse).
    void warn_malformed(const nlohmann::json& doc) const {
        for (auto it = doc.begin(); it != doc.end(); ++it) {
            const auto& s = it.value();
            const bool ok = s.is_object()
                && s.contains("id") && s["id"].is_string() && s["id"] == it.key()
                && s.contains("runs") && s["runs"].is_array()
                && s.contains("created_at") && s["created_at"].is_number_integer()
                && s.contains("updated_at") && s["updated_at"].is_number_integer();
            if (!ok)
                std::cerr << "⚠️  [sessions] session '" << it.key()
                          << "' in " << path_ << " does not match the schema" << std::endl;
        }
    }

    void quarantine() const {
        const long long ms = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
        const std::string aside = path_ + ".corrupt-" + std::to_string(ms);
        if (std::rename(path_.c_str(), aside.c_str()) == 0)
            std::cerr << "⚠️  [sessions] moved unreadable store to " << aside << std::endl;
        else
            std::cerr << "❌ [sessions] cannot move unreadable " << path_ << " aside: "
                      << std::strerror(errno) << std::endl;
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
            std::cerr << "❌ [sessions] cannot create temp file for " << path << ": "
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
            std::cerr << "❌ [sessions] cannot write " << path << ": " << std::strerror(err) << std::endl;
            ::unlink(tmp.data());
        }
        return ok;
    }
};

}  // namespace cari_store
