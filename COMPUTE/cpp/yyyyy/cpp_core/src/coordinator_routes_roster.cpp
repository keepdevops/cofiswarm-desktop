#include "coordinator_routes_includes.h"
#include "served_context.h"
#include "http_body.h"
#include "coordinator_routes_internal.h"
#include "cari_store/swarm_config_repo.h"

#include <mutex>
#include <set>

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
        if (!http_body::parse_object(req, res, body, "roster PUT")) return;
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
        // The UI sends back agents it read from the active config; the budget's
        // served_context belongs to that deployment, not to the saved roster.
        served_context::strip(body["agents"]);
        std::lock_guard<std::mutex> lock(write_mutex);
        // Read-modify-write of "agents" only, atomic (temp + rename) in the repo:
        // a crash mid-write must not leave a truncated roster.
        if (!cari_store::SwarmConfigRepo(source).replace_agents(body["agents"])) {
            reply_error(res, 500, "cannot save the roster to the source config " + source);
            return;
        }
        const size_t saved = body["agents"].size();
        std::cout << "💾 [roster] saved " << saved << " agents to " << source << std::endl;
        res.set_content(json({{"saved", saved}, {"path", source}}).dump(), "application/json");
    });
}
