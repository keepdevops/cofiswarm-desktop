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

inline bool write_modes_presets(const cari_store::SwarmConfigRepo& repo,
        const json& modes_config,
        std::mutex& presets_mutex,
        json& presets) {
    if (repo.path().empty()) return false;
    std::lock_guard<std::mutex> lk(presets_mutex);
    return repo.set_modes_presets(modes_config, presets);
}

inline bool mirror_modes_presets(const SwarmStores& stores,
        const json& modes_config,
        std::mutex& presets_mutex,
        json& presets) {
    bool ok = write_modes_presets(stores.active, modes_config, presets_mutex, presets);
    if (stores.has_source() && stores.source.path() != stores.active.path()) {
        bool src_ok = write_modes_presets(stores.source, modes_config, presets_mutex, presets);
        if (src_ok) {
            std::cout << "💾 [persist] mirrored modes to source "
                      << stores.source.path() << std::endl;
        } else {
            std::cerr << "⚠️  [persist] active config saved but source "
                      << stores.source.path()
                      << " could not be updated (edits will not survive redeploy)"
                      << std::endl;
        }
    }
    return ok;
}

} // namespace store_write
