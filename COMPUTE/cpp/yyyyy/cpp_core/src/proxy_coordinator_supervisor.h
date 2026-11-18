#pragma once
// Restarts the coordinator the proxy spawns on configure if it dies on its own.
//
// After a configure the proxy owns the coordinator: it kills whatever listens on
// the coordinator port and spawns a detached replacement. Nothing else watches
// that replacement, so a crash left the stack with a live proxy and UI but no
// coordinator. The proxy's own kills (configure, /api/shutdown-swarm) call
// retire() first, which bumps the generation: an exit from a retired coordinator,
// or a restart still waiting out its backoff, is then ignored. Crashes restart
// with a 1/2/4 s backoff, at most kMaxRestarts per kWindow, then stop loudly.
// External stops (brewctl down/shutdown, matrix-kill.sh) kill the proxy first or
// together with the coordinator, so there is no supervisor left to fight them.

#include "proxy_configure_spawn_detach.h"

#include <chrono>
#include <deque>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace coord_supervisor {

constexpr int kMaxRestarts = 3;
constexpr auto kWindow = std::chrono::seconds(60);

struct State {
    std::mutex mu;
    pid_t pid = 0;           // the supervised coordinator; 0 when none
    unsigned long gen = 0;   // bumped by retire(); stale exits/restarts compare it
    std::string bin, log;
    std::vector<std::string> args;
    std::deque<std::chrono::steady_clock::time_point> restarts;
};

inline State& state() {
    static State s;
    return s;
}

// Call before the proxy itself kills the coordinator, so that exit is not a crash.
inline void retire() {
    State& s = state();
    std::lock_guard<std::mutex> lock(s.mu);
    s.pid = 0;
    ++s.gen;
}

inline void on_exit(pid_t pid);

// Caller holds s.mu. Spawning under the lock means an instant exit cannot reach
// on_exit before pid is recorded.
inline pid_t spawn_locked(State& s) {
    const pid_t pid = spawn_detach::spawn_detached(s.bin, s.args, s.log, false, on_exit);
    s.pid = pid > 0 ? pid : 0;
    if (pid <= 0)
        std::cerr << "[Supervisor] ERROR: could not spawn coordinator " << s.bin << "\n";
    return pid;
}

// Spawn and supervise. A deliberate (re)launch starts with a fresh crash budget.
inline pid_t start(const std::string& bin, const std::vector<std::string>& args,
                   const std::string& log) {
    State& s = state();
    std::lock_guard<std::mutex> lock(s.mu);
    s.restarts.clear();
    s.bin = bin;
    s.args = args;
    s.log = log;
    return spawn_locked(s);
}

inline void on_exit(pid_t pid) {
    State& s = state();
    unsigned long gen;
    std::chrono::seconds backoff{1};
    {
        std::lock_guard<std::mutex> lock(s.mu);
        if (pid != s.pid) return;  // retired, or already replaced: expected
        s.pid = 0;
        const auto now = std::chrono::steady_clock::now();
        while (!s.restarts.empty() && now - s.restarts.front() > kWindow)
            s.restarts.pop_front();
        if (static_cast<int>(s.restarts.size()) >= kMaxRestarts) {
            std::cerr << "[Supervisor] ERROR: coordinator (pid " << pid << ") died "
                      << kMaxRestarts + 1 << " times within " << kWindow.count()
                      << " s — not restarting. See " << s.log
                      << "; relaunch the swarm once it is fixed.\n";
            return;
        }
        s.restarts.push_back(now);
        backoff = std::chrono::seconds(1 << (s.restarts.size() - 1));
        gen = s.gen;
        std::cerr << "[Supervisor] coordinator (pid " << pid << ") died unexpectedly — "
                  << "restarting in " << backoff.count() << " s (restart "
                  << s.restarts.size() << " of " << kMaxRestarts << " allowed per "
                  << kWindow.count() << " s)\n";
    }
    std::thread([gen, backoff] {
        std::this_thread::sleep_for(backoff);
        State& st = state();
        std::lock_guard<std::mutex> lock(st.mu);  // check + spawn atomically vs retire()
        if (st.gen != gen || st.pid != 0) {
            std::cerr << "[Supervisor] restart skipped — the coordinator was "
                         "replaced or stopped meanwhile\n";
            return;
        }
        const pid_t np = spawn_locked(st);
        if (np > 0)
            std::cerr << "[Supervisor] coordinator restarted (pid " << np << ")\n";
    }).detach();
}

} // namespace coord_supervisor
