#include "proxy_configure_kill_prepare.h"

#include "httplib.h"
#include "matrix_env.h"

#include <chrono>
#include <cstdlib>
#include <iostream>
#include <string>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

void proxy_configure_prepare_and_kill_ports(const std::vector<int>& ports,
                                            const std::string& proj) {
    mkdir(g_env.matrix_slots_dir.c_str(), 0755);
    mkdir((proj + "/logs").c_str(), 0755);
    mkdir((proj + "/agent_logs").c_str(), 0755);
    if (ports.empty()) return;

    // Kill by PORT only — leaves servers on every other port running. This is
    // what makes an incremental configure incremental (vs the blanket pkill).
    std::string kill_cmd = "lsof -ti:";
    for (size_t i = 0; i < ports.size(); ++i) {
        if (i) kill_cmd += ",";
        kill_cmd += std::to_string(ports[i]);
    }
    kill_cmd += " | xargs kill -9 2>/dev/null";
    system(kill_cmd.c_str());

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
