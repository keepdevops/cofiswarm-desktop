#pragma once

#include "json.hpp"

// Hard-stop the running swarm: SIGKILL every inference server this proxy spawned
// (llama/mlx/vllm/docker), kill the coordinator by port, and delete saved slot
// files under MATRIX_SLOTS_DIR. Leaves the proxy + UI up. Unconditional and
// idempotent — safe to call at any time, a no-op when nothing is running.
// Backs POST /api/shutdown-swarm. Returns a summary JSON; never throws.
nlohmann::json proxy_shutdown_swarm();
