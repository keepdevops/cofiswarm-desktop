#pragma once
// Modes/presets persistence for swarm_config_store.cpp only; the file
// I/O is cari_store::SwarmConfigRepo (DATA).

#include "swarm_config_store.h"
#include "swarm_config_roster.h"
#include "cari_store/swarm_config_repo.h"
#include <iostream>
#include <mutex>

namespace store_write {

using json = nlohmann::json;

inline bool write_modes_presets_to_file(const std::string& path,
        const json& modes_config,
        std::mutex& presets_mutex,
        json& presets) {
    if (path.empty()) return false;
    std::lock_guard<std::mutex> lk(presets_mutex);
    return cari_store::SwarmConfigRepo(path).set_modes_presets(modes_config, presets);
}

inline bool mirror_modes_presets(const SwarmPaths& paths,
        const json& modes_config,
        std::mutex& presets_mutex,
        json& presets) {
    bool ok = write_modes_presets_to_file(paths.active_config_path,
        modes_config, presets_mutex, presets);
    if (!paths.source_config_path.empty()
        && paths.source_config_path != paths.active_config_path) {
        bool src_ok = write_modes_presets_to_file(paths.source_config_path,
            modes_config, presets_mutex, presets);
        if (src_ok) {
            std::cout << "💾 [persist] mirrored modes to source "
                      << paths.source_config_path << std::endl;
        } else {
            std::cerr << "⚠️  [persist] active config saved but source "
                      << paths.source_config_path
                      << " could not be updated (edits will not survive redeploy)"
                      << std::endl;
        }
    }
    return ok;
}

} // namespace store_write
