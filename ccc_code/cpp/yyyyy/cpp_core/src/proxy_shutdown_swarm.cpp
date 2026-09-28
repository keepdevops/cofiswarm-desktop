#include "proxy_shutdown_swarm.h"

#include "httplib.h"
#include "matrix_env.h"
#include "proxy_configure_health.h"
#include "proxy_reap.h"

#include <cstdlib>
#include <iostream>
#include <string>

// Reap every inference backend regardless of which launch spawned it — "Shutdown
// Agent Swarm" means stop it all — but only OUR llama-servers: a bare
// `pkill -f llama-server` also killed the Go lineage's embed server on :8090 and
// the Go launcher's inference servers (see proxy_reap.h).
static void reap_inference_servers() {
    const std::string owned_llama = proxy_reap::owned_llama_reap_cmd(g_env.matrix_slots_dir);
    const char* kills[] = {
        owned_llama.c_str(),
        "pkill -f 'llama_cpp.server' 2>/dev/null",
        "pkill -f 'mlx_lm.server' 2>/dev/null",
        "pkill -f 'vllm.entrypoints' 2>/dev/null",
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
