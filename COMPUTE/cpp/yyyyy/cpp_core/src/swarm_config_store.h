#pragma once
// Persistence / JSON helpers only — do not include httplib here (HTTP binds in coordinator_routes_*).

#include "json.hpp"
#include "cari_store/presets_repo.h"
#include "cari_store/swarm_config_repo.h"
#include <mutex>
#include <string>

using json = nlohmann::json;

/// The coordinator's config repositories, built once by coordinator_set_state_paths
/// and passed in; nothing here constructs one. `source` is the optional project
/// mirror (MATRIX_SOURCE_CONFIG): an empty path means there is none.
struct SwarmStores {
    const cari_store::SwarmConfigRepo& active;
    const cari_store::SwarmConfigRepo& source;
    const cari_store::PresetsRepo& presets;
    bool has_source() const { return !source.path().empty(); }
};

bool agent_name_in_persisted_roster(const SwarmStores& stores, const std::string& name);

struct DualWriteOutcome {
    bool active_ok = false;
    bool source_ok = false;
};

DualWriteOutcome persist_agent_system_prompt(const SwarmStores& stores,
    const std::string& name, const std::string& system_prompt);

DualWriteOutcome persist_agent_description(const SwarmStores& stores,
    const std::string& name, const std::string& description);

struct TokenPersistParams {
    bool has_max = false;
    int max_tokens = 0;
    bool has_ctx = false;
    int context = 0;
    bool apply_read_timeout = false;
    int read_timeout_secs = 0;
};

DualWriteOutcome persist_agent_tokens(const SwarmStores& stores,
    const std::string& name, const TokenPersistParams& params);

/// Active file plus optional mirror (same logic as legacy persist_modes_config_locked body).
bool swarm_mirror_modes_presets(const SwarmStores& stores,
    const json& modes_config,
    std::mutex& presets_mutex,
    json& presets);
