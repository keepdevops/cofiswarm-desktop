#include "proxy_shutdown_swarm.h"

#include "httplib.h"
#include "matrix_env.h"
#include "proxy_configure_health.h"
#include "proxy_coordinator_supervisor.h"
#include "proxy_reap.h"

#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <dirent.h>
#include <iostream>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

// Reap every inference backend regardless of which launch spawned it — "Shutdown
// Agent Swarm" means stop it all — but only OURS. Bare name kills (`llama-server`,
// `mlx_lm.server`, `vllm.entrypoints`) also took down servers other tools
// started and a user's own mlx_lm runs; see proxy_reap.h for the markers we match.
// Nothing here spawns llama_cpp.server, so it is no longer reaped. The docker
// CLI takes no marker, so `docker model run` is matched on the exact argument
// shape proxy_configure_spawn.cpp uses for docker-vllm.
static void reap_inference_servers() {
    const std::string& slots = g_env.matrix_slots_dir;
    // SIGKILL. SIGTERM lets llama-server unwind a full KV pool before it
    // exits, so Shutdown returned while the servers were still resident and
    // the next Launch waited on those ports.
    const std::string kills[] = {
        proxy_reap::owned_llama_reap_cmd(slots, 9),
        proxy_reap::owned_python_reap_cmd(slots, "", 9),
        "pkill -9 -f -- 'docker model run .* --backend vllm --port [0-9]+ --gpu-memory-utilization' 2>/dev/null",
    };
    for (const std::string& cmd : kills) {
        // pkill returns 1 when nothing matched — not an error for us. Only a -1
        // (failed to run the command at all) is worth logging.
        if (std::system(cmd.c_str()) == -1)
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

// Drop saved KV slot files so the next launch does not restore them. Leave
// the convert-job bookkeeping that shares this directory.
static int clear_slot_files(const std::string& dir) {
    if (dir.empty()) return 0;
    DIR* d = opendir(dir.c_str());
    if (!d) {
        if (errno != ENOENT)
            std::cerr << "[Shutdown] cannot open slots dir " << dir
                      << ": " << std::strerror(errno) << "\n";
        return 0;
    }
    int removed = 0;
    while (dirent* ent = readdir(d)) {
        const std::string name = ent->d_name;
        if (name == "." || name == ".." || name == "convert-jobs.json") continue;
        if (name.rfind("convert-", 0) == 0 && name.size() >= 4
            && name.compare(name.size() - 4, 4, ".log") == 0)
            continue;
        const std::string path = dir + "/" + name;
        struct stat st;
        if (lstat(path.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) continue;
        if (unlink(path.c_str()) == 0) {
            ++removed;
        } else {
            std::cerr << "[Shutdown] failed to remove slot file " << path
                      << ": " << std::strerror(errno) << "\n";
        }
    }
    closedir(d);
    return removed;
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
    coord_supervisor::retire();  // a deliberate stop must not be restarted
    kill_coordinator();
    // Give SIGKILL a moment to drop the slot files before we unlink them.
    usleep(200 * 1000);
    const int slots_cleared = clear_slot_files(g_env.matrix_slots_dir);
    std::cout << "[Shutdown] Cleared " << slots_cleared << " slot file(s) from "
              << g_env.matrix_slots_dir << std::endl;

    // No launch is in progress after a full reap — clear stale per-port progress
    // so /api/configure/status doesn't report phantom "ready" ports.
    g_configure_progress.clear();

    std::cout << "[Shutdown] Done (coordinator_was_up=" << (coord_was_up ? "true" : "false")
              << ")" << std::endl;

    return {
        {"status", "ok"},
        {"coordinator_stopped", coord_was_up},
        {"slots_cleared", slots_cleared},
    };
}
