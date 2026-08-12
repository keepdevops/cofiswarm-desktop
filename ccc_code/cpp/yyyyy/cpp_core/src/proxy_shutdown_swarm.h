#pragma once

#include "json.hpp"

// Hard-stop the running swarm: reap every inference server (llama/mlx/vllm/docker)
// and kill the coordinator by port, leaving the proxy + UI up. Unconditional and
// idempotent — safe to call at any time, a no-op when nothing is running.
// Backs POST /api/shutdown-swarm. Returns a summary JSON; never throws.
nlohmann::json proxy_shutdown_swarm();
