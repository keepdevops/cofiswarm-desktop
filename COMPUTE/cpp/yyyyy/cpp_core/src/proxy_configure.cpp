#include "proxy_configure.h"
#include "backend_model_check.h"
#include "proxy_configure_agent_check.h"
#include "proxy_configure_internal.h"
#include "proxy_configure_ports.h"
#include "proxy_configure_health.h"
#include "proxy_configure_kill_prepare.h"
#include "proxy_configure_coordinator_startup.h"
#include "proxy_configure_diff.h"
#include "proxy_configure_health_docker.h"
#include "proxy_memory_budget_apply.h"
#include "proxy_validate.h"
#include "proxy_validate_vllm.h"
#include "matrix_env.h"

#include <iostream>
#include <string>

namespace {

bool ends_with_gguf(const std::string& s) {
    return s.size() > 5 && s.compare(s.size() - 5, 5, ".gguf") == 0;
}

}  // namespace

ConfigureResult handle_configure(const json& request_body, const std::string& proj) {
    // In-flight gate: reject a second configure while one is already running.
    // The proxy runs on httplib's default thread pool, so without this two
    // overlapping POSTs each pkill + respawn on the same fixed ports 8080-8090
    // and both respawn the coordinator — the classic double-coordinator wedge.
    // active is std::atomic<bool>; CAS false->true is the entry gate.
    bool expected = false;
    if (!g_configure_progress.active.compare_exchange_strong(expected, true))
        return {false, 409, {{"error", "A configure is already in progress. Wait for it to finish."},
                             {"code", "CONFIGURE_IN_PROGRESS"}}};
    // RAII: clear active on EVERY exit path (early returns + exceptions from
    // spawn/health/coordinator-respawn). A failed configure must not pin the
    // flag, or it would permanently lock out all future configures.
    struct ActiveGuard { ~ActiveGuard() { g_configure_progress.active.store(false); } } _active_guard;

    // Fresh launch clears any cancellation left by a prior shutdown, so this
    // configure runs to completion unless a NEW shutdown fires during it.
    g_configure_cancel.store(false);

    if (!request_body.contains("agents") || !request_body["agents"].is_array()
        || request_body["agents"].empty())
        return {false, 400, {{"error", "agents array required"}}};

    // Port affinity: reuse the ports the live swarm already runs on, so an
    // unchanged group keeps its port and the diff below can recognize it (else
    // auto-assign flip-flops ports and every group looks "changed").
    // Field types first: a mistyped one would otherwise throw mid-build (HTTP 500).
    json agents = request_body["agents"];
    if (const std::string bad = configure_agent_check::check_and_normalize(agents); !bad.empty()) {
        std::cerr << "[Configure] REJECTED: " << bad << std::endl;
        return {false, 400, {{"error", bad}}};
    }
    // A backend that cannot load its model is refused before anything is killed or spawned.
    const json problems = backend_model_check::roster_problems(agents);
    if (!problems.empty()) {
        std::string error;
        for (const auto& pr : problems) {
            if (!error.empty()) error += "; ";
            error += pr["agent"].get<std::string>() + ": " + pr["message"].get<std::string>();
        }
        std::cerr << "[Configure] refused: " << error << std::endl;
        return {false, 422, {{"error", error}, {"problems", problems}}};
    }
    auto built = proxy_configure_build_port_groups(
        std::move(agents), proxy_configure_active_model_ports(proj));
    if (!built.ok)
        return {false, built.status, built.body};

    // Size context and prompt cache from machine memory, across the WHOLE
    // roster (all groups share the pool) and before the diff, so a changed
    // plan respawns the groups it changes.
    if (const std::string refusal = proxy_apply_memory_budget(built.pgs); !refusal.empty()) {
        std::cerr << "[Configure] REJECTED: " << refusal << std::endl;
        return {false, 422, {{"error", refusal}}};
    }

    // Incremental diff: only respawn the port-groups that actually changed;
    // leave unchanged servers (and their loaded models) running.
    ConfigureDiff diff = proxy_configure_compute_diff(built.pgs, proj);
    bool servers_changed = !diff.to_spawn.empty() || !diff.to_kill.empty();

    // Skip entirely only when nothing a user could edit differs. This uses the
    // fine per-port signature (context/ctx_cap/parallel/…) plus a full roster
    // compare for coordinator-only fields (prompts/tokens) — the old coarse
    // {backend,model,names} check silently ignored all of those.
    if (!servers_changed && proxy_configure_roster_unchanged(built.agents, proj)) {
        std::cout << "[Configure] roster + servers unchanged — skipping respawn." << std::endl;
        return {true, 200, {{"status", "ok"}, {"unchanged", true}}};
    }
    std::cout << "[Configure] diff: " << diff.unchanged.size() << " kept, "
              << diff.to_spawn.size() << " (re)spawned, "
              << diff.to_kill.size() << " stopped"
              << (servers_changed ? "" : " (coordinator-only change)") << std::endl;

    // Progress reflects the whole roster; unchanged ports are already ready.
    g_configure_progress.reset(built.pgs);
    for (int p : diff.unchanged) g_configure_progress.set(p, "ready");

    // Pre-flight BEFORE any side effect. A bad model must not overwrite the
    // running swarm's active config or kill its servers, and every port this
    // launch would have started is marked "error" — left "pending", status
    // pollers read a failed launch as one still in progress (a UI hang).
    for (const auto& [port, g] : diff.to_spawn) {
        std::string err;
        if (g.backend == "llama")       err = validate_llama_model(g.model);
        else if (g.backend == "mlx")    err = validate_mlx_model(g.model, g_env.mlx_python);
        else if (g.backend == "vllm")   err = validate_vllm_model(g.model, g_env.vllm_python, g.context);
        else if (g.backend == "docker-vllm") err = validate_docker_vllm_model(g.model);
        else if (g.backend == "docker") err = proxy_configure_check_docker_model_runner(g.model);
        if (!err.empty()) {
            std::cerr << "[Configure] Pre-flight failed port " << port << ": " << err << "\n";
            for (const auto& kv : diff.to_spawn) g_configure_progress.set(kv.first, "error");
            return {false, 400, {{"error", err}, {"port", port}, {"model", g.model}}};
        }
    }

    std::string config_err;
    if (!proxy_configure_write_active_config(built.agents, built.pgs, proj, config_err))
        return {false, 500, {{"error", config_err}}};

    proxy_configure_prepare_and_kill_ports(diff.to_kill, proj);

    // Shutdown may have fired between the gate and here. Bail before spawning so
    // we don't bring servers up right after they were reaped.
    if (g_configure_cancel.load())
        return {false, 503, {{"error", "Launch cancelled — swarm was shut down."},
                             {"code", "LAUNCH_CANCELLED"}}};

    spawn_inference_servers(diff.to_spawn, proj);

    int health_timeout = 240;
    for (const auto& kv : diff.to_spawn) {
        if (kv.second.backend == "docker-vllm") { health_timeout = 600; break; }
    }
    auto failed = proxy_configure_wait_for_health(diff.to_spawn, health_timeout);
    // A shutdown during the health-wait aborts it early (see wait_for_health).
    // Reap any inference servers this launch spawned (shutdown's pkill already
    // did, but a race could have respawned one) and stop — no coordinator respawn.
    if (g_configure_cancel.load()) {
        std::vector<int> spawned;
        for (const auto& kv : diff.to_spawn) spawned.push_back(kv.first);
        proxy_configure_prepare_and_kill_ports(spawned, proj);
        return {false, 503, {{"error", "Launch cancelled — swarm was shut down."},
                             {"code", "LAUNCH_CANCELLED"}}};
    }
    if (!failed.empty()) {
        json fa = json::array();
        std::string fl;
        for (int p : failed) { fa.push_back(p); if (!fl.empty()) fl += ", "; fl += std::to_string(p); }
        std::cerr << "[Configure] Health timeout. Ports not ready: " << fl << "\n";
        std::string hint = ". MLX can take 1-2 min per model on first load.";
        for (int p : failed) {
            auto it = built.pgs.find(p);
            if (it != built.pgs.end() && it->second.backend == "llama") {
                hint = ". Llama ports must pass a /completion smoke test — see agent_logs/"
                       + std::to_string(p)
                       + ".log for 'Insufficient Memory' or 'Compute error' "
                         "(duplicate large models or too many agents for unified memory).";
                break;
            }
        }
        return {false, 503, {
            {"error", "Servers failed to become healthy within several minutes. Check agent_logs/"
                      + std::to_string(failed[0]) + ".log. Ports not ready: " + fl + hint},
            {"failedPorts", fa}
        }};
    }

    // Final gate before the coordinator respawn: if shutdown fired after health
    // passed, do NOT bring the coordinator back. Reap the just-spawned servers too.
    if (g_configure_cancel.load()) {
        std::vector<int> spawned;
        for (const auto& kv : diff.to_spawn) spawned.push_back(kv.first);
        proxy_configure_prepare_and_kill_ports(spawned, proj);
        return {false, 503, {{"error", "Launch cancelled — swarm was shut down."},
                             {"code", "LAUNCH_CANCELLED"}}};
    }

    proxy_configure_spawn_coordinator(proj);

    json servers = json::array();
    for (const auto& [port, g] : built.pgs) {
        std::string mn = g.model;
        if (auto sl = mn.rfind('/'); sl != std::string::npos) mn = mn.substr(sl + 1);
        if (ends_with_gguf(mn)) mn = mn.substr(0, mn.size() - 5);
        json na = json::array(); for (auto& n : g.names) na.push_back(n);
        servers.push_back({{"port",port},{"model",mn},{"agents",na},{"parallel",(int)g.names.size()}});
    }
    std::cout << "[Configure] Swarm online: " << servers.size() << " server(s)\n";
    return {true, 200, {{"status","ok"},{"servers",servers}}};
}
