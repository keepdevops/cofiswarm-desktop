#include "swarm_config_dir_load.h"

#include "path_expand.h"
#include "cari_store/agents_repo.h"
#include "cari_store/swarm_config_repo.h"

#include <filesystem>
#include <iostream>

namespace coordinator_config {

namespace fs = std::filesystem;
using nlohmann::json;

bool is_directory_path(const std::string& path) {
    std::error_code ec;
    return fs::is_directory(path, ec);
}

// One JSON object file (an agent or coordinator.json); the repo logs failures.
static bool read_json_file(const fs::path& p, json& out) {
    return cari_store::SwarmConfigRepo(p.string()).read(out);
}

bool load_swarm_config_from_dir(const std::string& path, json& out) {
    fs::path root(path);
    fs::path agents_dir = root / cari_store::AgentsRepo::kDirname;
    fs::path coord_file = root / "coordinator.json";

    // The repository lists, sorts and loads (prompts inlined), logging any failure.
    json agents;
    if (!cari_store::AgentsRepo::load_all(agents_dir, agents)) return false;

    for (auto& one : agents) {
        // The split files carry an `agent_id` slug; the legacy C++ schema
        // keys on `name`. We preserve agent_id as metadata but ensure name
        // exists (every file under DATA/config/agents/ carries one).
        if (!one.contains("name") || !one["name"].is_string()) {
            std::cerr << "❌ an agent under " << agents_dir << " is missing the 'name' field" << std::endl;
            return false;
        }
        // Expand ${MATRIX_MODEL_DIR} and rewrite the legacy /Users/Shared
        // prefix so configs are portable across machines.
        if (one.contains("model") && one["model"].is_string()) {
            one["model"] = expand_model_path(one["model"].get<std::string>());
        }
        if (one.contains("draft_model") && one["draft_model"].is_string()) {
            one["draft_model"] = expand_model_path(one["draft_model"].get<std::string>());
        }
    }

    out = json::object();
    out["agents"] = std::move(agents);

    if (fs::exists(coord_file)) {
        json coord_doc;
        if (!read_json_file(coord_file, coord_doc)) return false;
        if (coord_doc.contains("coordinator")) out["coordinator"] = coord_doc["coordinator"];
        if (coord_doc.contains("ui"))          out["ui"]          = coord_doc["ui"];
        if (coord_doc.contains("rag"))         out["rag"]         = coord_doc["rag"];
    } else {
        std::cerr << "ℹ️  no " << coord_file << " — running with built-in coordinator defaults"
                  << std::endl;
    }

    return true;
}

}  // namespace coordinator_config
