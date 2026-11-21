#include "proxy_configure_autotune.h"
#include "proxy_autotune.h"
#include "proxy_configure_agent_check.h"
#include "proxy_configure_diff.h"
#include "proxy_configure_ports.h"
#include "proxy_memory_budget_apply.h"
#include "proxy_models_scan.h"

#include <iostream>
#include <map>
#include <string>
#include <vector>

ConfigureResult proxy_configure_autotune(const json& request_body, const std::string& proj) {
    if (!request_body.contains("agents") || !request_body["agents"].is_array()
        || request_body["agents"].empty())
        return {false, 400, {{"error", "agents array required"}}};
    std::string mode = "fit";
    if (request_body.contains("mode")) {
        if (!request_body["mode"].is_string())
            return {false, 400, {{"error", "mode must be \"fit\" or \"fill\""}}};
        mode = request_body["mode"].get<std::string>();
        if (mode != "fit" && mode != "fill")
            return {false, 400, {{"error", "mode must be \"fit\" or \"fill\""}}};
    }

    json agents = request_body["agents"];
    if (const std::string bad = configure_agent_check::check_and_normalize(agents); !bad.empty()) {
        std::cerr << "[Autotune] rejected: " << bad << std::endl;
        return {false, 400, {{"error", bad}}};
    }
    auto built = proxy_configure_build_port_groups(
        agents, proxy_configure_active_model_ports(proj));
    if (!built.ok) return {false, built.status, built.body};

    std::vector<memory_budget::Group> groups;
    std::map<std::string, memory_budget::Pool> pools;
    json budget = nlohmann::json::object();
    proxy_apply_memory_budget(built.pgs, false, &budget, &groups, &pools);

    json models = json::array();
    try {
        models = proxy_scan_models_from_env();
    } catch (const std::exception& e) {
        std::cerr << "[Autotune] model scan failed: " << e.what() << std::endl;
        return {false, 500, {{"error", std::string("model scan failed: ") + e.what()}}};
    }

    json out = autotune::propose(request_body["agents"], groups, pools, models, mode);
    std::cerr << "[Autotune] mode=" << mode << " reason=\"" << out.value("reason", "")
              << "\" band=" << out.value("band", "") << " tuned="
              << (out.contains("tuned") ? out["tuned"].size() : 0) << std::endl;
    return {true, 200, out};
}
