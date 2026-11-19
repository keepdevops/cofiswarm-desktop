#include "proxy_stores.h"
#include "proxy_configure_kill_prepare.h"
#include "cari_store/agent_logs_repo.h"

#include "httplib.h"
#include "matrix_env.h"
#include "proxy_reap.h"

#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <iostream>
#include <string>
#include <thread>
#include <unistd.h>

void proxy_configure_prepare_and_kill_ports(const std::vector<int>& ports,
                                            const std::string& proj) {
    // Recursive: a missing ~/.matrix made a plain mkdir fail silently, and every
    // llama-server then exited on "--slot-save-path: not a directory".
    // The slots dir is engine scratch, not stored data; the log dirs belong to
    // their repositories.
    std::error_code ec;
    std::filesystem::create_directories(g_env.matrix_slots_dir, ec);
    if (ec)
        std::cerr << "[Configure] cannot create " << g_env.matrix_slots_dir << ": " << ec.message() << "\n";
    g_stores.launcher_logs.ensure_dir();  // each logs its own failure
    g_stores.agent_logs.ensure_dir();
    if (ports.empty()) return;

    // Kill by PORT only — leaves servers on every other port running. This is
    // what makes an incremental configure incremental (vs the blanket pkill).
    // Only our own listener on each port is killed (proxy_reap.h).
    const std::string kill_cmd = proxy_reap::owned_port_kill_cmd(ports, g_env.matrix_slots_dir);
    if (std::system(kill_cmd.c_str()) == -1)
        std::cerr << "[Configure] failed to run port kill (" << kill_cmd << ")\n";

    // Wait for exactly those ports to free up (stale procs can linger and answer
    // health checks with the wrong model).
    auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(15);
    while (std::chrono::steady_clock::now() < deadline) {
        bool any_busy = false;
        for (int p : ports) {
            httplib::Client cli("127.0.0.1", p);
            cli.set_connection_timeout(1);
            cli.set_read_timeout(1);
            if (cli.Get("/health")) { any_busy = true; break; }
        }
        if (!any_busy) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(300));
    }
}
