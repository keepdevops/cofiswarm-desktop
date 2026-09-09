#include "proxy_shutdown_swarm.h"

#include "httplib.h"
#include "matrix_env.h"
#include "proxy_configure_health.h"

#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>

// Reap every inference backend regardless of which launch spawned it. Mirrors the
// blanket kill in proxy_configure_kill_old_and_prepare_dirs — this is intentionally
// a full sweep (not port-scoped), because "Shutdown Agent Swarm" means stop it all.
static void reap_inference_servers() {
    static const char* kills[] = {
        "pkill -f llama-server 2>/dev/null",
        "pkill -f 'llama_cpp.server' 2>/dev/null",
        "pkill -f 'mlx_lm.server' 2>/dev/null",
        "pkill -f 'vllm.entrypoints' 2>/dev/null",
        // The API server above is not where the model lives: vLLM's worker
        // retitles itself "VLLM::EngineCore" with no arguments, so it survived
        // every sweep and kept the whole GPU reserved after shutdown.
        "pkill -f 'VLLM::' 2>/dev/null",
        "pkill -f 'docker model run' 2>/dev/null",
    };
    for (const char* cmd : kills) {
        // pkill returns 1 when nothing matched — not an error for us. Only a -1
        // (failed to run the command at all) is worth logging.
        if (std::system(cmd) == -1)
            std::cerr << "[Shutdown] Warning: failed to run reap command (" << cmd << ")\n";
    }
}

// True if the coordinator answers before we kill it — so the response can report
// whether there was actually a live coordinator to stop.
static bool coordinator_is_up() {
    httplib::Client cli("127.0.0.1", g_env.coordinator_port);
    cli.set_connection_timeout(1);
    cli.set_read_timeout(1);
    return static_cast<bool>(cli.Get("/api/health"));
}

// Kill the coordinator by PORT (catches it regardless of argv — bare or --config).
// CRITICAL: filter to LISTENing sockets only (-sTCP:LISTEN). A bare `lsof -ti:PORT`
// also returns CLIENTS with an open connection to that port — and mid-session the
// proxy itself holds a forwarded connection to the coordinator, so an unfiltered
// kill -9 takes the proxy down too (the request that triggered this shutdown then
// dies with "failed to fetch"). Listener-only kills exactly the coordinator.
static void kill_coordinator() {
    std::string cmd = "lsof -nP -iTCP:" + std::to_string(g_env.coordinator_port) +
                      " -sTCP:LISTEN -t | xargs kill -9 2>/dev/null";
    if (std::system(cmd.c_str()) == -1)
        std::cerr << "[Shutdown] Warning: failed to run coordinator kill (" << cmd << ")\n";
}

// Drop the last /api/configure's roster so the next GET /api/swarm-config (and
// therefore the next Launch, which seeds itself from that GET) falls back to
// the on-disk swarm-config.json instead of replaying whatever profile was
// active before this Stop. Without this, Stop -> Launch loops forever on the
// stale roster in g_env.active_config_path regardless of what swarm-config.json
// or a freshly activated roster profile says.
static void clear_active_config() {
    if (std::remove(g_env.active_config_path.c_str()) != 0 && errno != ENOENT) {
        std::cerr << "[Shutdown] Warning: could not remove active config ("
                  << g_env.active_config_path << ")\n";
    }
}

nlohmann::json proxy_shutdown_swarm() {
    std::cout << "[Shutdown] Reaping swarm: inference servers + coordinator (port "
              << g_env.coordinator_port << ")" << std::endl;

    // Cancel any in-flight launch FIRST, so a configure that is mid-spawn or in
    // its health-wait aborts instead of respawning the servers + coordinator we
    // are about to reap. Set before reaping to close the race in both directions.
    g_configure_cancel.store(true);

    const bool coord_was_up = coordinator_is_up();
    reap_inference_servers();
    kill_coordinator();
    clear_active_config();

    // No launch is in progress after a full reap — clear stale per-port progress
    // so /api/configure/status doesn't report phantom "ready" ports.
    g_configure_progress.clear();

    std::cout << "[Shutdown] Done (coordinator_was_up=" << (coord_was_up ? "true" : "false")
              << ")" << std::endl;

    return {
        {"status", "ok"},
        {"coordinator_stopped", coord_was_up},
    };
}
