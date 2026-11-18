#pragma once
// Coordinator presets mirrored to <repo>/presets/<name>.json.
//
// In addition to the embedded `coordinator.presets` section of the swarm
// config, each saved preset is mirrored to its own presets/<name>.json file so
// presets live as real, individually-shareable files that survive a redeploy.
// On startup the directory is the source of truth (files win over the embedded
// section). The file I/O is cari_store::PresetsRepo (DATA); this header
// only picks which config the directory sits beside.

#include "swarm_config_store.h"   // SwarmPaths
#include "cari_store/presets_repo.h"
#include "json.hpp"

#include <string>

namespace presets_dir {

using json = nlohmann::json;

// presets/ lives next to the source swarm-config.json (repo root), falling back
// to the active config's directory when no source path is configured.
inline cari_store::PresetsRepo repo_for(const SwarmPaths& paths) {
    return cari_store::PresetsRepo::beside_config(
        !paths.source_config_path.empty() ? paths.source_config_path : paths.active_config_path);
}

// Write presets/<name>.json. Logs and returns false on any failure.
inline bool write_file(const SwarmPaths& paths, const std::string& name, const json& bundle) {
    return repo_for(paths).put(name, bundle);
}

// Remove presets/<name>.json. A missing file is success.
inline bool remove_file(const SwarmPaths& paths, const std::string& name) {
    return repo_for(paths).remove(name);
}

// Load every presets/*.json into `presets`; returns the count loaded.
inline int load_into(const SwarmPaths& paths, json& presets) {
    return repo_for(paths).load_into(presets);
}

} // namespace presets_dir
