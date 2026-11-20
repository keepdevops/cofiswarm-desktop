#include "proxy_stores.h"
#include "proxy_configure_coordinator_startup.h"

#include "matrix_env.h"
#include "proxy_coordinator_supervisor.h"
#include "cari_store/agent_logs_repo.h"
#include "cari_store/swarm_config_repo.h"

#include "httplib.h"

#include <chrono>
#include <cstdlib>
#include <iostream>
#include <thread>
#include <unistd.h>

void proxy_configure_spawn_coordinator(const std::string& proj) {
    setenv("MATRIX_SOURCE_CONFIG", g_stores.deployed.path().c_str(), 1);

    // Free the coordinator port before spawning the new instance. launch.py starts
    // a BARE `coordinator` (no --config, reads swarm-config.json); the configure-time
    // cleanup only `pkill`s `coordinator --config`, so the bare one survives. It
    // used to double-bind the port via httplib's SO_REUSEPORT and take some of the
    // requests ("agent X port N not responding", 0 agents answer); http_listen.h
    // now binds exclusively, so the new coordinator would instead wait ~3 s and
    // exit 1. Killing by port frees it for the new one regardless of argv.
    // LISTEN-only: a bare `lsof -ti:PORT` also returns CLIENTS connected to the
    // port — including the proxy's own forwarded connection to the coordinator —
    // so an unfiltered kill -9 can take the proxy down mid-reconfigure. Filtering
    // to the listening socket kills exactly the (old) coordinator.
    coord_supervisor::retire();  // this kill is ours, not a crash
    std::string kill_cmd = "lsof -nP -iTCP:" + std::to_string(g_env.coordinator_port) +
                           " -sTCP:LISTEN -t | xargs kill -9 2>/dev/null";
    if (system(kill_cmd.c_str()) == -1)
        std::cerr << "[Configure] Warning: failed to run coordinator-port cleanup ("
                  << kill_cmd << ")\n";
    std::this_thread::sleep_for(std::chrono::milliseconds(300));  // let port unbind

    // The coordinator binary sits beside the proxy (g_env.bin_dir), NOT in the
    // project root: shipped, the root is the launcher's run dir and the binaries
    // are in dist/bin; dev follows the same layout. Runtime data stays in proj.
    const std::string coord_bin =
        (g_env.bin_dir.empty() ? proj : g_env.bin_dir) + "/coordinator";
    if (access(coord_bin.c_str(), X_OK) != 0)
        std::cerr << "[Configure] ERROR: coordinator binary not executable at "
                  << coord_bin << " — run `npm run build:bin`\n";
    // Supervised: restarted if it dies on its own (proxy_coordinator_supervisor.h).
    coord_supervisor::start(coord_bin, {"--config", g_env.active_config_path},
                            g_stores.agent_logs.path_for("coordinator"));

    auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(8);
    bool coord_ready = false;
    while (std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(300));
        try {
            httplib::Client cli("127.0.0.1", g_env.coordinator_port);
            cli.set_connection_timeout(1);
            cli.set_read_timeout(2);
            auto r = cli.Get("/api/health");
            if (r && r->status == 200) {
                coord_ready = true;
                break;
            }
        } catch (const std::exception& e) {
            std::cerr << "[Configure] coordinator health probe failed: " << e.what() << std::endl;
        }
    }
    if (!coord_ready) {
        std::cerr << "[Configure] Warning: coordinator did not respond within 8 s — "
                     "UI health poll may show offline briefly.\n";
    }
}
