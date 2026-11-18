#include "coordinator_routes_cache.h"
#include "response_cache.h"

#include <iostream>

void apply_startup_response_cache_config(const nlohmann::json& startup_config) {
    if (!startup_config.contains("coordinator")
        || !startup_config["coordinator"].contains("cache")) {
        return;
    }
    const auto& c = startup_config["coordinator"]["cache"];
    int ttl = c.value("ttl_secs", 0);
    int max_entries = c.value("max_entries", 0);
    if (ttl > 0 || max_entries > 0) {
        response_cache::configure(ttl, (size_t)std::max(0, max_entries));
    }
    if (c.value("enabled", false)) {
        response_cache::set_enabled(true);
        std::cout << "💾 response cache enabled (ttl="
                  << response_cache::stats().ttl_secs << "s, max="
                  << response_cache::stats().max_entries << ")" << std::endl;
    }
}
