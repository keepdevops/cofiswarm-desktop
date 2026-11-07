#include "coordinator_routes_includes.h"
#include "coordinator_routes_internal.h"

#include <cstdio>
#include <fstream>
#include <mutex>
#include <set>
#include <unistd.h>

// PUT /api/roster — the UI's Launch saves the agents it just sent to
// /api/configure, so roster edits outlive the running stack. Only the source
// config is written, and only its "agents" key. The active config already holds
// the built roster (assigned ports, budgeted contexts); saving that back would
// pin stale ports and ratchet every context down on each launch.

namespace {

const std::set<std::string> kBackendIds = {"llama", "mlx", "vllm", "docker", "docker-vllm"};

// Returns the first problem, or "" when the roster is safe to save.
std::string roster_problem(const json& body) {
    if (!body.is_object() || !body.contains("agents") || !body["agents"].is_array())
        return "expected an object with an 'agents' array";
    const json& agents = body["agents"];
    if (agents.empty()) return "'agents' must not be empty";
    std::set<std::string> names;
    for (const auto& a : agents) {
        if (!a.is_object()) return "every agent must be an object";
        if (!a.contains("name") || !a["name"].is_string() || a["name"].get<std::string>().empty())
            return "every agent needs a non-empty string 'name'";
        const std::string name = a["name"].get<std::string>();
        if (!a.contains("model") || !a["model"].is_string() || a["model"].get<std::string>().empty())
            return "agent '" + name + "' needs a non-empty string 'model'";
        if (!names.insert(name).second) return "duplicate agent name '" + name + "'";
        for (const char* key : {"backend", "engine"}) {
            if (!a.contains(key)) continue;
            if (!a[key].is_string() || !kBackendIds.count(a[key].get<std::string>()))
                return "agent '" + name + "' has an unknown " + key;
        }
    }
    return "";
}

// Temp file + rename: a crash mid-write must not leave a truncated roster.
bool replace_file(const std::string& path, const std::string& text) {
    const std::string tmp = path + ".tmp." + std::to_string(::getpid());
    {
        std::ofstream out(tmp, std::ios::trunc);
        out << text;
        out.flush();
        if (!out.good()) {
            std::cerr << "❌ [roster] cannot write " << tmp << std::endl;
            std::remove(tmp.c_str());
            return false;
        }
    }
    if (std::rename(tmp.c_str(), path.c_str()) != 0) {
        std::cerr << "❌ [roster] cannot replace " << path << std::endl;
        std::remove(tmp.c_str());
        return false;
    }
    return true;
}

void reply_error(httplib::Response& res, int status, const std::string& message) {
    std::cerr << "❌ [roster PUT] " << message << std::endl;
    res.status = status;
    res.set_content(json({{"error", message}}).dump(), "application/json");
}

}  // namespace

void register_coordinator_routes_roster(httplib::Server& svr, CoordinatorState& st) {
    svr.Put("/api/roster", [&st](const httplib::Request& req, httplib::Response& res) {
        static std::mutex write_mutex;
        json body;
        try {
            body = json::parse(req.body);
        } catch (const std::exception& e) {
            reply_error(res, 400, std::string("invalid JSON: ") + e.what());
            return;
        }
        const std::string problem = roster_problem(body);
        if (!problem.empty()) {
            reply_error(res, 400, problem);
            return;
        }
        const std::string source = st.swarm_paths().source_config_path;
        if (source.empty()) {
            reply_error(res, 500, "no source config is set, so the roster cannot be saved");
            return;
        }
        std::lock_guard<std::mutex> lock(write_mutex);
        json doc;
        if (!read_swarm_config_doc(source, doc) || !doc.is_object()) {
            reply_error(res, 500, "cannot read the source config " + source);
            return;
        }
        doc["agents"] = body["agents"];
        if (!replace_file(source, doc.dump(2))) {
            reply_error(res, 500, "cannot write the source config " + source);
            return;
        }
        const size_t saved = body["agents"].size();
        std::cout << "💾 [roster] saved " << saved << " agents to " << source << std::endl;
        res.set_content(json({{"saved", saved}, {"path", source}}).dump(), "application/json");
    });
}
