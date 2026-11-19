#pragma once
// Inline agent-wiring helpers — included only by coordinator_setup.cpp.

#include "coordinator_setup.h"
#include "agent_client.h"
#include "coordinator_presets_dir.h"
#include "coordinator_custom_modes.h"
#include "modes/mode.h"
#include "stack_ports.h"
#include "served_context.h"
#include <iostream>
#include <string>

namespace setup_wire {

inline std::string normalize_dispatch(std::string d) {
    if (d == "inprocess") return "inproc";
    return d;
}

// `swarm` must be a boolean. A malformed value fails closed (server-only):
// a typo like "false" must not leak swarm traffic onto a dedicated backend.
inline bool parse_swarm_flag(const nlohmann::json& a, const std::string& name) {
    if (!a.contains("swarm")) return true;
    if (a["swarm"].is_boolean()) return a["swarm"].get<bool>();
    std::cerr << "❌ agent '" << name << "': 'swarm' must be a boolean, got "
              << a["swarm"].dump() << "; treating as server-only (swarm=false)" << std::endl;
    return false;
}

inline void wire_agents(CoordinatorState& state, const nlohmann::json& config) {
    for (auto& a : config["agents"]) {
        std::string backend_val = a.contains("backend") ? a["backend"].get<std::string>() : "";
        // vLLM (native or via docker model runner) speaks the OpenAI server API
        // and exposes /metrics + /reset_prefix_cache — distinct from llama's
        // /slots shape — so it needs its own engine tag or the pressure/KV-clear
        // paths (which branch on engine) would treat it as llama and no-op.
        std::string engine = a.contains("engine") ? a["engine"].get<std::string>()
                             : (backend_val == "mlx" ? "mlx"
                               : (backend_val == "vllm" || backend_val == "docker-vllm") ? "vllm"
                               : backend_val == "docker" ? "docker" : "llama");
        int max_conc = a.contains("max_concurrency") && a["max_concurrency"].is_number_integer()
                       ? a["max_concurrency"].get<int>()
                       : (engine == "mlx" ? 1 : 0);
        Agent ag;
        ag.name              = a["name"].get<std::string>();
        ag.port              = a.value("port", stack_ports::kDynamicPortBase);
        ag.read_timeout_secs = a.value("read_timeout_secs", 120);
        ag.max_tokens        = a.value("max_tokens", 1024);
        ag.system_prompt     = a.value("system_prompt", std::string(""));
        ag.description       = a.value("description", "");
        if (a.contains("tags") && a["tags"].is_array())
            for (const auto& t : a["tags"])
                if (t.is_string()) ag.tags.push_back(t.get<std::string>());
        ag.backend         = backend_val;
        ag.engine          = engine;
        ag.model           = a.value("model", "");
        ag.dispatch            = normalize_dispatch(
            a.value("dispatch", std::string("http")));
        ag.quant               = a.value("quant", std::string(""));
        ag.use_flash_attention = a.value("use_flash_attention", false);
        ag.draft_model     = a.value("draft_model", "");
        ag.draft_max         = a.value("draft_max", 0);
        ag.max_input_tokens  = a.value("max_input_tokens", 0);
        ag.max_output_tokens = a.value("max_output_tokens", 0);
        ag.context_window    = served_context::effective(a);  // lower of context and what the server serves
        ag.max_concurrency   = max_conc;
        ag.kv_token_budget   = a.value("kv_token_budget", 0);
        ag.inference_backend = a.value("inference_backend", std::string(""));
        ag.temperature       = a.value("temperature", 0.8);
        ag.swarm             = parse_swarm_flag(a, ag.name);
        state.agents.push_back(ag);
    }
    init_port_concurrency(state.agents);
}

inline void apply_coordinator_section(CoordinatorState& state, const nlohmann::json& config) {
    if (!config.contains("coordinator")) return;
    const auto& coord = config["coordinator"];
    if (coord.contains("modes") && coord["modes"].is_object())
        state.modes_config = coord["modes"];
    // Phase 4: replay user-named graph presets as selectable custom modes before
    // default_mode is resolved (so a custom default_mode can bind).
    custom_modes::register_all(state);
    if (coord.contains("presets") && coord["presets"].is_object()) {
        state.presets = coord["presets"];
        std::cout << "🎛️  loaded " << state.presets.size() << " preset(s)" << std::endl;
    }
    // Per-file presets in <repo>/presets/ are the source of truth and override
    // the embedded section above (see coordinator_presets_dir.h).
    if (!state.presets.is_object()) state.presets = nlohmann::json::object();
    presets_dir::load_into(state.swarm_paths(), state.presets);
    if (coord.contains("default_mode") && coord["default_mode"].is_string()) {
        const std::string desired = coord["default_mode"].get<std::string>();
        if (!modes::set_active(desired)) {
            std::cerr << "⚠️  default_mode '" << desired
                      << "' not registered; staying on '" << modes::active() << "'" << std::endl;
        }
    }
}

} // namespace setup_wire
