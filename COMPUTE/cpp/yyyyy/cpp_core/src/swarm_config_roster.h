#pragma once

#include "json.hpp"
#include "cari_store/swarm_config_repo.h"
#include <functional>
#include <string>

using json = nlohmann::json;

struct SwarmStores;

bool agent_name_in_persisted_roster(const SwarmStores& stores, const std::string& name);

void swarm_config_roster_cache_invalidate(const std::string& path);

/// Upsert one agent row in `repo` (an injected repository); false if it has no path.
bool swarm_config_upsert_agent_json_field(const cari_store::SwarmConfigRepo& repo,
    const std::string& name, const std::function<void(json&)>& apply_or_build_minimal);
