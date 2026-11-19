#pragma once
// Coordinator presets mirrored to <repo>/presets/<name>.json.
//
// In addition to the embedded `coordinator.presets` section of the swarm
// config, each saved preset is mirrored to its own presets/<name>.json file so
// presets live as real, individually-shareable files that survive a redeploy.
// On startup the directory is the source of truth (files win over the embedded
// section). The file I/O is cari_store::PresetsRepo (DATA), built once by
// coordinator_set_state_paths beside the source config (else the active one).

#include "swarm_config_store.h"   // SwarmStores
#include "cari_store/presets_repo.h"
#include "json.hpp"

#include <string>

namespace presets_dir {

using json = nlohmann::json;

// Write presets/<name>.json. Logs and returns false on any failure.
inline bool write_file(const SwarmStores& stores, const std::string& name, const json& bundle) {
    return stores.presets.put(name, bundle);
}

// Remove presets/<name>.json. A missing file is success.
inline bool remove_file(const SwarmStores& stores, const std::string& name) {
    return stores.presets.remove(name);
}

// Load every presets/*.json into `presets`; returns the count loaded.
inline int load_into(const SwarmStores& stores, json& presets) {
    return stores.presets.load_into(presets);
}

} // namespace presets_dir
