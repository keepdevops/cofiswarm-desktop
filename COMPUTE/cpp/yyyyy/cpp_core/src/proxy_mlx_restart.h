#pragma once
// Clear MLX servers' state by restarting them in place.
//
// mlx_lm.server keeps an LRU prompt cache and has no HTTP route to clear it, so
// a restart is the only real clear. /api/clear-cache used to pkill every MLX
// server and report "restarted" while nothing respawned them — MLX agents then
// stayed down until the next configure. This stops OUR mlx servers (by port,
// owner-marked only — proxy_reap.h) and spawns them again from the active
// config, with the same model and port.

#include "json.hpp"

#include <string>

// Returns {status: "restarting"|"none"|"skipped"|"error", ports: [...], ...}.
// "restarting" means respawned; the models load in the background, the same
// as after a configure. "skipped" means a configure is in flight.
nlohmann::json proxy_restart_mlx_servers(const std::string& proj);
