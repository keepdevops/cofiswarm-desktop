#include "config/swarm_config_resolve.h"

#include <fstream>
#include <iostream>
#include <string>

namespace swarm_config_resolve {
namespace {

bool file_readable(const std::string& path) {
    std::ifstream f(path);
    return f.good();
}

}  // namespace

bool open_config_path(const std::string& requested, std::string& resolved_path) {
    static const char* kLocal = "swarm-config.json";

    if (file_readable(requested)) {
        resolved_path = requested;
        return true;
    }
    std::cerr << "⚠️  Could not open swarm config: " << requested << std::endl;

    if (requested != kLocal && file_readable(kLocal)) {
        std::cerr << "   Using local " << kLocal << " instead." << std::endl;
        resolved_path = kLocal;
        return true;
    }
    std::cerr << "❌ No swarm config found. Generate one: "
              << "python3 ccc_scripts/build_swarm_config.py" << std::endl;
    return false;
}

}  // namespace swarm_config_resolve
