#include "coordinator_routes_internal.h"

#include <iostream>
#include <map>
#include <mutex>
#include <set>

std::vector<Agent> filter_agents_for_mode(CoordinatorState& st, const std::string& mode_name) {
    // Server-only agents (swarm=false) are never dispatched, even when a roster
    // names them explicitly — they back external tools, not the swarm.
    std::vector<Agent> members;
    for (const auto& a : st.agents) if (a.swarm) members.push_back(a);

    std::lock_guard<std::mutex> lock(st.modes_config_mutex);
    if (!st.modes_config.contains(mode_name)) return members;
    const auto& cfg = st.modes_config[mode_name];
    if (!cfg.contains("agents") || !cfg["agents"].is_array() || cfg["agents"].empty()) {
        return members;
    }
    std::map<std::string, const Agent*> by_name;
    for (const auto& a : members) by_name[a.name] = &a;
    std::vector<Agent> filtered;
    std::set<std::string> picked;
    for (const auto& item : cfg["agents"]) {
        if (!item.is_string()) continue;
        const std::string n = item.get<std::string>();
        auto it = by_name.find(n);
        if (it == by_name.end()) {
            bool known = false;
            for (const auto& a : st.agents) {
                if (a.name != n) continue;
                known = true;
                if (!a.swarm)
                    std::cerr << "⚠️  mode '" << mode_name << "' roster names server-only agent '"
                              << n << "' (swarm=false); skipping" << std::endl;
            }
            // A stale roster otherwise shrinks the mode with no trace of why.
            if (!known)
                std::cerr << "⚠️  mode '" << mode_name << "' roster names unknown agent '"
                          << n << "'; skipping" << std::endl;
            continue;
        }
        if (mode_name == "pipeline" || picked.insert(n).second) {
            filtered.push_back(*it->second);
            picked.insert(n);
        }
    }
    for (const auto& key : {"synthesizer"}) {
        if (cfg.contains(key) && cfg[key].is_string()) {
            const std::string n = cfg[key].get<std::string>();
            auto it = by_name.find(n);
            if (it != by_name.end() && picked.insert(n).second) {
                filtered.push_back(*it->second);
            }
        }
    }
    return filtered.empty() ? members : filtered;
}
