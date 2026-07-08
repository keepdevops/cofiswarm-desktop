#pragma once
#include "coordinator_context.h"
#include <string>

// Dynamic custom graph modes (Phase 4). A user-named graph preset (see
// /api/graphs) becomes its own independently-selectable coordinator mode: it is
// registered in the mode registry (so it appears in /api/modes and passes the
// set_active gate) and its edges/rounds are mirrored into modes_config[<name>]
// so the topology executor runs the drawn graph when that mode is active.
//
// Per-pattern auto-saves ("pattern:<id>") and the 4 built-in mode names are NOT
// promoted to modes — those are handled by the built-in registry / per-pattern
// UI restore.
namespace custom_modes {

// True for the 4 compile-time modes, which must never be shadowed by a preset.
bool is_reserved_mode_name(const std::string& name);

// True for the per-pattern auto-save namespace ("pattern:<id>").
bool is_pattern_key(const std::string& name);

// Register (or refresh) a custom mode from a preset payload:
// {base_mode?, edges, rounds?}. No-op for reserved / pattern keys.
void apply(CoordinatorState& st, const std::string& name, const nlohmann::json& preset);

// Unregister a custom mode and drop its executor config. No-op for reserved /
// pattern keys or unknown names.
void remove(CoordinatorState& st, const std::string& name);

// Startup replay: register every user-named preset in modes_config["_graph_presets"]
// as a mode. Call once after modes_config is loaded and the built-in modes exist.
void register_all(CoordinatorState& st);

}  // namespace custom_modes
