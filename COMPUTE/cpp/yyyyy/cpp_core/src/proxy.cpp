#include "http_listen.h"
#include "gpu_budget.h"
#include "httplib.h"
#include "matrix_env.h"
#include "proxy_routes.h"
#include "origin_gate.h"
#include "http_exception_log.h"
#include "stack_ports.h"

#include <iostream>
#include <string>
#include <cstdlib>
#include <climits>
#include <cstdint>
#include <unistd.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif

// Worker threads for the HTTP server, and how long an idle keep-alive
// connection may hold one. See the comment at svr.new_task_queue below.
static constexpr size_t PROXY_THREAD_POOL = 64;
static constexpr time_t PROXY_KEEPALIVE_SEC = 1;

// Absolute directory of this executable. Sibling binaries (the coordinator) live
// here in both layouts — dist/bin when shipped, and in dev since build:bin
// installs there too. argv[0] is only the fallback: it may be a bare PATH name.
static std::string exe_dir(const char* argv0) {
    char buf[PATH_MAX] = {0};
    std::string exe;
#ifdef __APPLE__
    uint32_t n = sizeof(buf);
    if (_NSGetExecutablePath(buf, &n) == 0) exe = buf;
#else
    ssize_t n = readlink("/proc/self/exe", buf, sizeof(buf) - 1);
    if (n > 0) exe.assign(buf, static_cast<size_t>(n));
#endif
    if (exe.empty()) exe = argv0;
    char real[PATH_MAX];
    if (realpath(exe.c_str(), real)) exe = real;
    else std::cerr << "[proxy] Warning: realpath(" << exe << ") failed; using it as-is\n";
    auto sl = exe.rfind('/');
    return sl == std::string::npos ? std::string(".") : exe.substr(0, sl);
}

int main(int argc, char* argv[]) {
    // `proxy --print-gpu-budget`: the GPU pool the memory budget plans against,
    // as JSON, for `cofiswarm-desktop models` to check a roster fits before it
    // downloads. Reads only the machine; no env init, no server.
    if (argc > 1 && std::string(argv[1]) == "--print-gpu-budget") {
        std::cout << gpu_budget_json() << "\n";
        return 0;
    }
    // Project root = where swarm-config.json / agent_logs
    // live and runtime state is written. The launcher stages a writable run dir and
    // passes it via MATRIX_PROJECT_ROOT; fall back to the executable's own directory
    // (source/dev checkout, where the binary sits at the repo root).
    std::string proj_root;
    if (const char* pr = std::getenv("MATRIX_PROJECT_ROOT"); pr && pr[0]) {
        proj_root = pr;
    } else {
        proj_root = argv[0];
        if (auto sl = proj_root.rfind('/'); sl != std::string::npos)
            proj_root = proj_root.substr(0, sl);
        else proj_root = ".";
    }

    matrix_env_init(proj_root);
    g_env.bin_dir = exe_dir(argv[0]);

    httplib::Server svr;
    svr.set_read_timeout(660, 0);
    svr.set_write_timeout(660, 0);
    // Every open connection pins a worker thread, idle keep-alives included, and
    // a UI tab polls every ~1 s over up to 6 connections, so it never goes idle.
    // httplib's default pool (max(8, cores-1)) let two tabs starve a third: its
    // new connections queued for a 5 s keep-alive expiry, past the UI's health
    // timeout. A wider pool and a 1 s keep-alive release threads promptly.
    svr.new_task_queue = [] { return new httplib::ThreadPool(PROXY_THREAD_POOL); };
    svr.set_keep_alive_timeout(PROXY_KEEPALIVE_SEC);

    origin_gate::install(svr, origin_gate::from_env(stack_ports::ui()), "Proxy");
    http_exception_log::install(svr, "Proxy");
    register_proxy_routes(svr, proj_root);

    // Bind host — MATRIX_BIND_HOST pins loopback for the non-networked desktop
    // license; default 0.0.0.0 (server/dev).
    const char* bh = std::getenv("MATRIX_BIND_HOST");
    const std::string bind_host = (bh && bh[0]) ? bh : "0.0.0.0";
    std::cout << "  MATRIX_MODEL_DIR=" << g_env.model_dir << "\n";
    std::cout << "  MATRIX_LLAMA_SERVER=" << g_env.llama_server_bin << "\n";
    std::cout << "  bin dir=" << g_env.bin_dir << "\n";
    return http_listen::serve(svr, bind_host, g_env.proxy_port, "Proxy",
        "Matrix Proxy active on http://" + bind_host + ":" + std::to_string(g_env.proxy_port));
}
