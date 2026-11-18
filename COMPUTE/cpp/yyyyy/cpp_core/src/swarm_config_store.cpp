#include "swarm_config_store.h"
#include "swarm_config_roster.h"
#include "swarm_config_store_write.h"

#include <mutex>

DualWriteOutcome persist_agent_system_prompt(const SwarmPaths& paths,
        const std::string& name, const std::string& system_prompt) {
    DualWriteOutcome o;
    auto apply = [&](json& row) { row["system_prompt"] = system_prompt; };
    o.active_ok = swarm_config_upsert_agent_json_field(paths.active_config_path, name, apply);
    o.source_ok = paths.source_config_path.empty()
        ? false
        : swarm_config_upsert_agent_json_field(paths.source_config_path, name, apply);
    return o;
}

DualWriteOutcome persist_agent_description(const SwarmPaths& paths,
        const std::string& name, const std::string& description) {
    DualWriteOutcome o;
    auto apply = [&](json& row) { row["description"] = description; };
    o.active_ok = swarm_config_upsert_agent_json_field(paths.active_config_path, name, apply);
    o.source_ok = paths.source_config_path.empty()
        ? false
        : swarm_config_upsert_agent_json_field(paths.source_config_path, name, apply);
    return o;
}

DualWriteOutcome persist_agent_tokens(const SwarmPaths& paths,
        const std::string& name, const TokenPersistParams& p) {
    DualWriteOutcome o;
    auto apply = [&](json& row) {
        if (p.has_max) row["max_tokens"] = p.max_tokens;
        if (p.has_ctx) row["context"] = p.context;
        if (p.apply_read_timeout) row["read_timeout_secs"] = p.read_timeout_secs;
    };
    auto upsert_path = [&](const std::string& path) -> bool {
        return swarm_config_upsert_agent_json_field(path, name, apply);
    };
    o.active_ok = upsert_path(paths.active_config_path);
    o.source_ok = paths.source_config_path.empty()
        ? true
        : upsert_path(paths.source_config_path);
    return o;
}

bool swarm_write_modes_presets_to_file(const std::string& path,
        const json& modes_config,
        std::mutex& presets_mutex,
        json& presets) {
    return store_write::write_modes_presets_to_file(path, modes_config, presets_mutex, presets);
}

bool swarm_mirror_modes_presets(const SwarmPaths& paths,
        const json& modes_config,
        std::mutex& presets_mutex,
        json& presets) {
    return store_write::mirror_modes_presets(paths, modes_config, presets_mutex, presets);
}
