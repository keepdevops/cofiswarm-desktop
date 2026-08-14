#include "proxy_configure_kill_prepare.h"

#include "httplib.h"
#include "matrix_env.h"

#include <chrono>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <string>
#include <sys/stat.h>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

// Inference agents bind this contiguous port range; the same set drives both the
// stale-process kill and the port-free wait below. The coordinator is NOT killed
// here — proxy_configure_spawn_coordinator kills it by port right before respawn,
// so it keeps serving the UI through the (multi-minute) health wait.
constexpr int kInferencePorts[] = {8080,8081,8082,8083,8084,8085,8086,8087,8088,8089,8090};

namespace {

// Read a whitespace-separated list of PIDs from a shell command. Returns empty
// on any failure (command missing, no matches) — every caller treats "no pids"
// as "nothing to kill", which is the safe reading.
std::vector<pid_t> collect_pids(const std::string& cmd) {
    std::vector<pid_t> pids;
    FILE* f = popen(cmd.c_str(), "r");
    if (!f) {
        std::cout << "[Configure] WARN: could not run pid probe: " << cmd << std::endl;
        return pids;
    }
    long v = 0;
    while (fscanf(f, "%ld", &v) == 1)
        if (v > 1) pids.push_back(static_cast<pid_t>(v));
    pclose(f);
    return pids;
}

// Engines are posix_spawn'd directly by this process (spawn_detach.h) and
// NOTHING waitpid()s them, so an exited server lingers as a zombie and a bare
// kill(p, 0) keeps reporting it alive. Reap it here: waitpid both clears the
// zombie and proves the process is gone. A pid that is not our child (an engine
// worker is a grandchild, reparented on orphaning) gives ECHILD — fall back to
// the signal probe for those.
bool pid_alive(pid_t p) {
    int status = 0;
    pid_t r = waitpid(p, &status, WNOHANG);
    if (r == p) return false;
    return ::kill(p, 0) == 0;
}

std::string join_ports(const std::vector<int>& ports) {
    std::string s;
    for (size_t i = 0; i < ports.size(); ++i) {
        if (i) s += ",";
        s += std::to_string(ports[i]);
    }
    return s;
}

}  // namespace

// NOTE: currently UNREFERENCED — every configure path goes through
// proxy_configure_prepare_and_kill_ports below (proxy_configure.cpp:81,115,147).
// Kept as the blanket "stop everything" sweep, but do not assume a fix applied
// here is live: the VLLM:: pkill sat in this function while the incremental path
// went on orphaning EngineCore for 17 launches straight.
void proxy_configure_kill_old_and_prepare_dirs(const std::string& proj) {
    system("pkill -f llama-server 2>/dev/null");
    system("pkill -f 'llama_cpp.server' 2>/dev/null");
    system("pkill -f 'mlx_lm.server' 2>/dev/null");
    system("pkill -f 'vllm.entrypoints' 2>/dev/null");
    // vLLM's engine worker rewrites its process title to "VLLM::EngineCore" and
    // keeps NO arguments, so the line above never matched it. Killing only the
    // API server orphaned this to init still holding the model — 11.1 GB of a
    // 12 GB card — and the respawn below then failed to allocate. The weights
    // live in this process, not the API server.
    system("pkill -f 'VLLM::' 2>/dev/null");
    system("pkill -f 'docker model run' 2>/dev/null");

    std::string kill_cmd = "lsof -ti:";
    bool first = true;
    for (int p : kInferencePorts) {
        if (!first) kill_cmd += ",";
        kill_cmd += std::to_string(p);
        first = false;
    }
    kill_cmd += " | xargs kill -9 2>/dev/null";
    system(kill_cmd.c_str());

    // Wait for all inference ports to be free before spawning new servers.
    // A fixed sleep is not sufficient — stale processes can linger past it and
    // answer health checks with the wrong model.
    auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(15);
    while (std::chrono::steady_clock::now() < deadline) {
        bool any_busy = false;
        for (int p : kInferencePorts) {
            httplib::Client cli("127.0.0.1", p);
            cli.set_connection_timeout(1);
            cli.set_read_timeout(1);
            if (cli.Get("/health")) { any_busy = true; break; }
        }
        if (!any_busy) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(300));
    }
    mkdir(g_env.matrix_slots_dir.c_str(), 0755);
    mkdir((proj + "/logs").c_str(), 0755);
    mkdir((proj + "/agent_logs").c_str(), 0755);
}

void proxy_configure_prepare_and_kill_ports(const std::vector<int>& ports,
                                            const std::string& proj) {
    mkdir(g_env.matrix_slots_dir.c_str(), 0755);
    mkdir((proj + "/logs").c_str(), 0755);
    mkdir((proj + "/agent_logs").c_str(), 0755);
    if (ports.empty()) return;

    // Kill by PORT only — leaves servers on every other port running. This is
    // what makes an incremental configure incremental (vs the blanket pkill).
    const std::string port_list = join_ports(ports);
    std::vector<pid_t> listeners =
        collect_pids("lsof -ti:" + port_list + " 2>/dev/null");
    if (listeners.empty()) return;

    // An engine's weights do not necessarily live in the process holding the
    // port. vLLM's API server forks VLLM::EngineCore, and THAT child owns the
    // model — 10.6 GB of a 12 GB card. Record the children before killing the
    // parents, so a child that outlives its parent can still be found by pid;
    // we cannot re-derive it afterwards, because an orphan reparents to init
    // (or to a systemd --user subreaper, which is why "PPID == 1" is not a
    // reliable orphan test on this box).
    std::vector<pid_t> children;
    for (pid_t p : listeners)
        for (pid_t c : collect_pids("pgrep -P " + std::to_string(p) + " 2>/dev/null"))
            children.push_back(c);

    // SIGTERM, not SIGKILL. The API server's shutdown handler is what reaps its
    // own EngineCore ("[shutdown] Process manager: send sigterm to process
    // EngineCore"); SIGKILL skips it and strands the child holding the GPU,
    // so the very next spawn OOMs against its own predecessor.
    for (pid_t p : listeners) ::kill(p, SIGTERM);

    // Graceful window: wait for the listeners to actually exit. Ports freeing is
    // not enough — a torn-down socket with a live process still holds VRAM.
    auto grace = std::chrono::steady_clock::now() + std::chrono::seconds(12);
    while (std::chrono::steady_clock::now() < grace) {
        bool any_alive = false;
        for (pid_t p : listeners) if (pid_alive(p)) { any_alive = true; break; }
        if (!any_alive) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(300));
    }

    // Escalate only for what refused to go.
    for (pid_t p : listeners) {
        if (!pid_alive(p)) continue;
        std::cout << "[Configure] pid " << p << " ignored SIGTERM after 12s; SIGKILL"
                  << std::endl;
        ::kill(p, SIGKILL);
    }

    // Backstop: a child that survived its parent is orphaned and will hold its
    // model forever. Reap by the pids captured above, so we never touch an
    // engine belonging to a port group this incremental configure is keeping.
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    for (pid_t c : children) {
        if (!pid_alive(c)) continue;
        std::cout << "[Configure] orphaned engine child pid " << c
                  << " outlived its server; SIGKILL (would hold GPU memory)"
                  << std::endl;
        ::kill(c, SIGKILL);
    }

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
