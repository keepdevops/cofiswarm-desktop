#pragma once
// HistoryRepo — persistence for history.json, the coordinator's run log
// (data layer, header-only).
//
// Format (unchanged): a JSON array of run objects, written as nlohmann dump(2)
// with no trailing newline. Writes are atomic: temp file, fsync, rename (the
// old writer truncated in place, so a crash mid-write lost the whole log).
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

class HistoryRepo {
public:
    static constexpr const char* kFilename = "history.json";

    explicit HistoryRepo(std::string path) : path_(std::move(path)) {}

    /// history.json beside a config file; a directory config (or a bare
    /// filename) keeps it in the working directory, as the coordinator always has.
    static HistoryRepo beside_config(const std::string& config_path) {
        std::error_code ec;
        if (std::filesystem::is_directory(config_path, ec)) return HistoryRepo(kFilename);
        const std::string dir = config_path.substr(0, config_path.rfind('/') + 1);
        return HistoryRepo(dir + kFilename);
    }

    const std::string& path() const { return path_; }

    /// Load every run into `out`. A missing file is an empty log (true).
    /// A corrupt file or a non-array is moved aside to <path>.corrupt-<ms> and
    /// logged, so the next save cannot overwrite it; `out` is empty, returns false.
    bool load(std::vector<nlohmann::json>& out) const {
        out.clear();
        std::ifstream in(path_);
        if (!in.is_open()) return true;
        nlohmann::json doc;
        try {
            doc = nlohmann::json::parse(in);
        } catch (const std::exception& e) {
            std::cerr << "❌ [history] parse failed (" << path_ << "): " << e.what() << std::endl;
            in.close();
            quarantine();
            return false;
        }
        if (!doc.is_array()) {
            std::cerr << "❌ [history] " << path_ << " is not a JSON array" << std::endl;
            in.close();
            quarantine();
            return false;
        }
        for (const auto& run : doc)
            if (!run.is_object())
                std::cerr << "⚠️  [history] non-object entry in " << path_ << " kept as is" << std::endl;
        out = doc.get<std::vector<nlohmann::json>>();
        return true;
    }

    /// Replace the file atomically. Holds history.json.lock for the write.
    bool save(const std::vector<nlohmann::json>& runs) const {
        Exclusive lock(path_);
        if (!lock) return false;
        return atomic_replace(path_, nlohmann::json(runs).dump(2));
    }

    /// Load, let `edit` change the runs, and save, under one lock.
    /// `edit` returns true when the file should be written. A missing file
    /// is an empty log. Returns false when the lock, the load, or the save fails.
    template <class Edit>
    bool update(Edit edit) const {
        Exclusive lock(path_);
        if (!lock) return false;
        std::vector<nlohmann::json> runs;
        if (!load(runs)) return false;
        if (!edit(runs)) return true;
        return atomic_replace(path_, nlohmann::json(runs).dump(2));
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
                std::cerr << "❌ [history] cannot lock an empty path" << std::endl;
                return false;
            }
            namespace fs = std::filesystem;
            const fs::path target(path_);
            const fs::path dir = target.has_parent_path() ? target.parent_path() : fs::path(".");
            std::error_code ec;
            fs::create_directories(dir, ec);
            if (ec) {
                std::cerr << "❌ [history] cannot create " << dir.string()
                          << " for the lock: " << ec.message() << std::endl;
                return false;
            }
            const std::string lock = path_ + ".lock";
            fd_ = ::open(lock.c_str(), O_CREAT | O_RDWR, 0644);
            if (fd_ < 0) {
                std::cerr << "❌ [history] cannot open " << lock << ": "
                          << std::strerror(errno) << std::endl;
                return false;
            }
            if (::flock(fd_, LOCK_EX) != 0) {
                std::cerr << "❌ [history] cannot lock " << lock << ": "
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
                std::cerr << "❌ [history] cannot unlock " << path_ << ".lock: "
                          << std::strerror(errno) << std::endl;
            ::close(fd_);
            fd_ = -1;
        }
    };

    void quarantine() const {
        const long long ms = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
        const std::string aside = path_ + ".corrupt-" + std::to_string(ms);
        if (std::rename(path_.c_str(), aside.c_str()) == 0)
            std::cerr << "⚠️  [history] moved unreadable store to " << aside << std::endl;
        else
            std::cerr << "❌ [history] cannot move unreadable " << path_ << " aside: "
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
            std::cerr << "❌ [history] cannot create temp file for " << path << ": "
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
            std::cerr << "❌ [history] cannot write " << path << ": " << std::strerror(err) << std::endl;
            ::unlink(tmp.data());
        }
        return ok;
    }
};

}  // namespace cari_store
