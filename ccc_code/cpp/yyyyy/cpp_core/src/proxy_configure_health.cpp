#include "proxy_configure_health.h"

#include "httplib.h"

#include <chrono>
#include <set>
#include <thread>
#include <iostream>

// Definition of the global progress tracker declared in the header.
ConfigureProgress g_configure_progress;
// Definition of the configure cancellation token (see header).
std::atomic<bool> g_configure_cancel{false};

std::vector<int> proxy_configure_wait_for_health(
    const std::map<int, PortGroup>& pgs,
    int timeout_secs)
{
    auto deadline = std::chrono::steady_clock::now()
                    + std::chrono::seconds(timeout_secs);
    auto model_basename = [](const std::string& path) -> std::string {
        auto sl = path.rfind('/');
        return sl == std::string::npos ? path : path.substr(sl + 1);
    };

    // Ports that have already passed health — skip re-checking them.
    std::set<int> ready;
    // A listener that answered with a different model will not become ours.
    // Retrying it for the whole timeout is how a foreign server stalls launch.
    std::set<int> mismatch;

    auto check_remaining = [&]() -> std::vector<int> {
        std::vector<int> failed;
        for (const auto& [port, g] : pgs) {
            if (ready.count(port) || mismatch.count(port)) continue;
            try {
                httplib::Client cli("127.0.0.1", port);
                // Short reads while a model is still mapping weights. A 30s
                // read held the whole launch on one port that was not ready.
                cli.set_connection_timeout(1);
                cli.set_read_timeout(2);

                bool ok = false;
                if (g.backend == "mlx" || g.backend == "docker"
                    || g.backend == "vllm" || g.backend == "docker-vllm") {
                    auto r = cli.Get("/v1/models");
                    ok = r && r->status == 200;
                } else {
                    // llama: require /health + correct model in /v1/models
                    auto hr = cli.Get("/health");
                    if (!hr || hr->status != 200) { failed.push_back(port); continue; }
                    auto mr = cli.Get("/v1/models");
                    if (!mr || mr->status != 200) { failed.push_back(port); continue; }
                    const std::string expected = model_basename(g.model);
                    if (!expected.empty() && mr->body.find(expected) == std::string::npos) {
                        std::cerr << "[Health] port " << port
                                  << ": wrong model (expected " << expected << ")\n";
                        mismatch.insert(port);
                        continue;
                    }
                    ok = true;
                }

                if (ok) {
                    // Smoke-decode: /health can pass while GPU is exhausted and
                    // /completion returns 500 "Compute error."
                    if (g.backend == "llama") {
                        json probe = {{"prompt", "hi"}, {"n_predict", 1}, {"stream", false}};
                        cli.set_read_timeout(8);
                        auto cr = cli.Post("/completion", probe.dump(), "application/json");
                        if (!cr || cr->status != 200
                            || cr->body.find("Compute error") != std::string::npos) {
                            std::cerr << "[Health] port " << port
                                      << ": completion probe failed (GPU memory or stale slots?)\n";
                            failed.push_back(port);
                            continue;
                        }
                    }
                    ready.insert(port);
                    g_configure_progress.set(port, "ready");
                } else {
                    failed.push_back(port);
                }
            } catch (const std::exception& e) {
                std::cerr << "[Configure] health check of port " << port << " failed: " << e.what() << std::endl;
                failed.push_back(port);
            }
        }
        return failed;
    };

    while (std::chrono::steady_clock::now() < deadline) {
        // Shutdown requested mid-wait: abort immediately (the servers we are
        // polling were just reaped) so the launch doesn't hang the full timeout
        // and never reaches the coordinator respawn. Report the not-yet-ready
        // ports as failed so handle_configure bails out.
        if (g_configure_cancel.load()) {
            std::vector<int> remaining;
            for (const auto& [port, g] : pgs) if (!ready.count(port)) remaining.push_back(port);
            return remaining;
        }
        auto failed = check_remaining();
        if (failed.empty() && mismatch.empty()) return {};
        if (failed.empty()) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(250));
    }

    // Final check — mark anything still not ready as error. Mismatches were
    // excluded from the poll; they are still failures.
    auto final_failed = check_remaining();
    for (int port : mismatch) final_failed.push_back(port);
    for (int port : final_failed)
        g_configure_progress.set(port, "error");
    return final_failed;
}
