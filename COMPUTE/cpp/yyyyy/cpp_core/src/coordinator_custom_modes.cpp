#include "coordinator_custom_modes.h"
#include "modes/mode.h"

#include <iostream>
#include <optional>
#include <string>

namespace custom_modes {

namespace {
const char* PATTERN_PREFIX = "pattern:";

// Base modes carry the non-streaming runner a custom mode reuses for /api/dispatch;
// the streaming path (/api/architect/stream) runs the actual graph via edges.
ModeFn base_runner(const std::string& base_mode) {
    if (auto b = modes::get(base_mode)) return b->run;
    if (auto f = modes::get("flat")) return f->run;  // always registered
    return ModeFn{};
}
}  // namespace

bool is_reserved_mode_name(const std::string& name) {
    return name == "flat" || name == "pipeline"
        || name == "cascade" || name == "router";
}

bool is_pattern_key(const std::string& name) {
    return name.rfind(PATTERN_PREFIX, 0) == 0;
}

void apply(CoordinatorState& st, const std::string& name, const nlohmann::json& preset) {
    if (name.empty() || is_reserved_mode_name(name) || is_pattern_key(name)) return;

    // Mirror the preset's topology into the mode's executor config so the graph
    // executor (which reads modes_config[active]) runs it. Edges are stored
    // verbatim; build_graph filters them against the live roster at run time.
    {
        std::lock_guard<std::mutex> lock(st.modes_config_mutex);
        nlohmann::json& cfg = st.modes_config[name];
        if (!cfg.is_object()) cfg = nlohmann::json::object();
        cfg["edges"] = (preset.contains("edges") && preset["edges"].is_array())
            ? preset["edges"] : nlohmann::json::array();
        if (preset.contains("rounds") && preset["rounds"].is_number_integer())
            cfg["rounds"] = preset["rounds"];
        else
            cfg.erase("rounds");
        // Routing: absent keeps "all" (every saved graph runs as before).
        for (const char* k : {"route", "router", "max_select"}) {
            if (preset.contains(k)) cfg[k] = preset[k];
            else cfg.erase(k);
        }
    }

    // Register (idempotent — duplicate names are ignored by the registry).
    if (!modes::get(name)) {
        const std::string base = preset.value("base_mode", std::string("cascade"));
        modes::register_mode({name, "Custom graph (" + base + " base)", base_runner(base)});
    }
}

void remove(CoordinatorState& st, const std::string& name) {
    if (is_reserved_mode_name(name) || is_pattern_key(name)) return;
    modes::unregister(name);
    std::lock_guard<std::mutex> lock(st.modes_config_mutex);
    st.modes_config.erase(name);
}

void register_all(CoordinatorState& st) {
    nlohmann::json presets;
    {
        std::lock_guard<std::mutex> lock(st.modes_config_mutex);
        if (st.modes_config.contains("_graph_presets")
            && st.modes_config["_graph_presets"].is_object())
            presets = st.modes_config["_graph_presets"];
    }
    if (!presets.is_object()) return;
    int n = 0;
    for (auto it = presets.begin(); it != presets.end(); ++it) {
        if (is_reserved_mode_name(it.key()) || is_pattern_key(it.key())) continue;
        apply(st, it.key(), it.value());
        ++n;
    }
    if (n > 0)
        std::cout << "🕸 registered " << n << " custom graph mode(s) from presets" << std::endl;
}

}  // namespace custom_modes
