#include "proxy_configure_plan.h"
#include "backend_model_check.h"
#include "proxy_configure_agent_check.h"
#include "proxy_configure_diff.h"
#include "proxy_configure_ports.h"
#include "proxy_memory_budget_apply.h"
#include "memory_budget_report.h"

#include <algorithm>
#include <iostream>
#include <string>

namespace {

// Display name: last path component without .gguf, as /api/configure reports it.
std::string short_model(std::string mn) {
    if (auto sl = mn.rfind('/'); sl != std::string::npos) mn = mn.substr(sl + 1);
    if (mn.size() > 5 && mn.compare(mn.size() - 5, 5, ".gguf") == 0) mn.resize(mn.size() - 5);
    return mn;
}

}  // namespace

ConfigureResult proxy_configure_plan(const json& request_body, const std::string& proj) {
    if (!request_body.contains("agents") || !request_body["agents"].is_array()
        || request_body["agents"].empty())
        return {false, 400, {{"error", "agents array required"}}};

    // First, from the request as sent, so EVERY answer below carries it: a roster
    // the build rejects (no context, a string ctx_cap) must not blank the verdict.
    // Reported, not refused: the UI shows them and /api/configure enforces them.
    const json problems = backend_model_check::roster_problems(request_body["agents"]);
    json agents = request_body["agents"];
    if (const std::string bad = configure_agent_check::check_and_normalize(agents); !bad.empty()) {
        std::cerr << "[Plan] rejected: " << bad << std::endl;
        return {false, 400, {{"error", bad}, {"problems", problems}}};
    }
    // Same affinity as a real launch, so an unchanged group shows its live port.
    auto built = proxy_configure_build_port_groups(
        std::move(agents), proxy_configure_active_model_ports(proj));
    if (!built.ok) {
        json body = built.body;
        body["problems"] = problems;
        return {false, built.status, body};
    }

    // log=false: the plan is a preview; the real launch logs the [Budget] lines.
    // No plan (budget off, nothing to size): an empty report, host_known false.
    json budget = memory_budget::report({}, {}, {});
    if (const std::string refusal = proxy_apply_memory_budget(built.pgs, false, &budget);
        !refusal.empty()) {
        std::cerr << "[Plan] rejected: " << refusal << std::endl;
        return {false, 422, {{"error", refusal}, {"problems", problems}, {"budget", budget}}};
    }

    const ConfigureDiff diff = proxy_configure_compute_diff(built.pgs, proj);
    json servers = json::array();
    for (const auto& [port, g] : built.pgs) {
        json names = json::array();
        for (const auto& n : g.names) names.push_back(n);
        const bool keep = std::find(diff.unchanged.begin(), diff.unchanged.end(), port)
                          != diff.unchanged.end();
        servers.push_back({
            {"port", port},
            {"backend", g.backend},
            {"model", short_model(g.model)},
            {"model_path", g.model},
            {"agents", names},
            {"parallel", g.parallel > 0 ? g.parallel : static_cast<int>(g.names.size())},
            {"context", g.context},
            {"cache_ram_mib", g.cache_ram_mib},
            {"action", keep ? "keep" : "start"},
        });
    }
    json stop = json::array();
    for (int p : diff.to_kill)
        if (!built.pgs.count(p)) stop.push_back(p);  // a restarted port is "start", not "stop"
    return {true, 200, {{"status", "plan"}, {"servers", servers}, {"stop", stop},
                  {"problems", problems}, {"budget", budget}}};
}
