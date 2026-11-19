#pragma once
// AgentLogsRepo — paths and tails for agent_logs/ (data layer, header-only).
//
// Files (unchanged): <port>.log (engine output, written by the spawned child),
// <name>.log (e.g. coordinator.log), <name>.jsonl (JSON lines). This class
// resolves paths, makes the directory and reads tails; it never rewrites a log.
// The same class serves the sibling logs/ directory. Imports nothing from
// UI / COMPUTE.

#include <cctype>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace cari_store {

class AgentLogsRepo {
public:
    static constexpr const char* kDirname = "agent_logs";
    /// Launcher/brewctl logs and pidfiles, beside agent_logs/.
    static constexpr const char* kLauncherDirname = "logs";

    explicit AgentLogsRepo(std::string dir) : dir_(std::move(dir)) {}

    static AgentLogsRepo in_project(const std::string& proj) {
        return AgentLogsRepo(proj + "/" + kDirname);
    }

    static AgentLogsRepo launcher_in_project(const std::string& proj) {
        return AgentLogsRepo(proj + "/" + kLauncherDirname);
    }

    /// [A-Za-z0-9][A-Za-z0-9._-]*, no "..": a name can only map inside dir().
    static bool safe_name(const std::string& name) {
        if (name.empty() || !std::isalnum(static_cast<unsigned char>(name[0]))) return false;
        if (name.find("..") != std::string::npos) return false;
        for (char c : name)
            if (!std::isalnum(static_cast<unsigned char>(c)) && c != '.' && c != '_' && c != '-')
                return false;
        return true;
    }

    const std::string& dir() const { return dir_; }

    /// <dir>/<name><suffix> (suffix ".log" or ".jsonl"), or "" (logged) if unsafe.
    std::string path_for(const std::string& name, const std::string& suffix = ".log") const {
        if (!safe_name(name) || (suffix != ".log" && suffix != ".jsonl")) {
            std::cerr << "❌ [logs] unsafe log name rejected: '" << name << suffix << "'" << std::endl;
            return "";
        }
        return dir_ + "/" + name + suffix;
    }

    /// The engine log for a port, or "" (logged) for an invalid port.
    std::string path_for_port(int port) const {
        if (port <= 0 || port >= 65536) {
            std::cerr << "❌ [logs] not a port: " << port << std::endl;
            return "";
        }
        return path_for(std::to_string(port));
    }

    bool exists(const std::string& path) const {
        std::error_code ec;
        return !path.empty() && std::filesystem::is_regular_file(path, ec);
    }

    /// Create the directory (recursively). Logs and returns false on failure.
    bool ensure_dir() const {
        std::error_code ec;
        std::filesystem::create_directories(dir_, ec);
        if (ec) {
            std::cerr << "[Configure] cannot create " << dir_ << ": " << ec.message() << "\n";
            return false;
        }
        return true;
    }

    /// Last `n` non-empty lines of `path` (a path from this repo). False if unreadable.
    bool tail(const std::string& path, int n, std::vector<std::string>& out) const {
        out.clear();
        std::ifstream f(path);
        if (!f.is_open()) return false;
        std::vector<std::string> all;
        for (std::string l; std::getline(f, l);)
            if (!l.empty()) all.push_back(l);
        const size_t keep = n > 0 ? static_cast<size_t>(n) : 0;
        const size_t start = all.size() > keep ? all.size() - keep : 0;
        out.assign(all.begin() + static_cast<std::ptrdiff_t>(start), all.end());
        return true;
    }

private:
    std::string dir_;
};

}  // namespace cari_store
