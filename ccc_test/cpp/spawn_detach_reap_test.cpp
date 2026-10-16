// Regression test: children started by spawn_detached must be reaped when they
// exit, not left as zombies under the proxy.
// Build/run:
//   clang++ -std=c++17 -I../../ccc_code/cpp/yyyyy/cpp_core/src spawn_detach_reap_test.cpp -o /tmp/spawn_reap && /tmp/spawn_reap
#include "proxy_configure_spawn_detach.h"
#include <cerrno>
#include <chrono>
#include <csignal>
#include <cstdio>
#include <thread>

static int failures = 0;

// A zombie still answers kill(pid, 0); only a reaped pid gives ESRCH.
static bool reaped_within(pid_t pid, int ms) {
    for (int waited = 0; waited < ms; waited += 50) {
        if (kill(pid, 0) == -1 && errno == ESRCH) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    return false;
}

static void check(bool ok, const char* what) {
    std::printf("%s %s\n", ok ? "PASS" : "FAIL", what);
    if (!ok) ++failures;
}

int main() {
    const std::string log = "/dev/null";

    pid_t ok_pid = spawn_detach::spawn_detached("/usr/bin/true", {}, log);
    check(ok_pid > 0, "spawn returns child pid");
    check(reaped_within(ok_pid, 3000), "clean exit is reaped");

    pid_t err_pid = spawn_detach::spawn_detached("/bin/sh", {"-c", "exit 3"}, log);
    check(reaped_within(err_pid, 3000), "non-zero exit is reaped");

    pid_t sig_pid = spawn_detach::spawn_detached("/bin/sleep", {"30"}, log);
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
    kill(sig_pid, SIGTERM);
    check(reaped_within(sig_pid, 3000), "signal-killed child is reaped");

    pid_t bad_pid = spawn_detach::spawn_detached("/nonexistent/binary", {}, log);
    check(bad_pid == -1 || reaped_within(bad_pid, 3000), "failed spawn leaves no zombie");

    std::printf(failures ? "%d FAILED\n" : "ALL PASSED\n", failures);
    return failures ? 1 : 0;
}
