#include "swarm_config_store.h"
#include "swarm_config_roster.h"
#include "swarm_config_store_write.h"

#include <mutex>

DualWriteOutcome persist_agent_system_prompt(const SwarmStores& stores,
        const std::string& name, const std::string& system_prompt) {
    DualWriteOutcome o;
    auto apply = [&](json& row) { row["system_prompt"] = system_prompt; };
    o.active_ok = swarm_config_upsert_agent_json_field(stores.active, name, apply);
    o.source_ok = !stores.has_source()
        ? false
        : swarm_config_upsert_agent_json_field(stores.source, name, apply);
    return o;
}

DualWriteOutcome persist_agent_description(const SwarmStores& stores,
        const std::string& name, const std::string& description) {
    DualWriteOutcome o;
    auto apply = [&](json& row) { row["description"] = description; };
    o.active_ok = swarm_config_upsert_agent_json_field(stores.active, name, apply);
    o.source_ok = !stores.has_source()
        ? false
        : swarm_config_upsert_agent_json_field(stores.source, name, apply);
    return o;
}

DualWriteOutcome persist_agent_tokens(const SwarmStores& stores,
        const std::string& name, const TokenPersistParams& p) {
    DualWriteOutcome o;
    auto apply = [&](json& row) {
        if (p.has_max) row["max_tokens"] = p.max_tokens;
        if (p.has_ctx) row["context"] = p.context;
        if (p.apply_read_timeout) row["read_timeout_secs"] = p.read_timeout_secs;
    };
    o.active_ok = swarm_config_upsert_agent_json_field(stores.active, name, apply);
    o.source_ok = !stores.has_source()
        ? true
        : swarm_config_upsert_agent_json_field(stores.source, name, apply);
    return o;
}

bool swarm_mirror_modes_presets(const SwarmStores& stores,
        const json& modes_config,
        std::mutex& presets_mutex,
        json& presets) {
    return store_write::mirror_modes_presets(stores, modes_config, presets_mutex, presets);
}
