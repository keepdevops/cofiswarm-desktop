#include "coordinator_routes_architect_stream_modes.h"
#include "agent_client.h"
#include "modes/router_selected_parse.h"

#include <map>
#include <unordered_set>
#include <iostream>

void run_stream_router_mode(const std::vector<Agent>& agents,
                            const nlohmann::json& cfg,
                            const RecallPrompt& prompt,
                            std::atomic<bool>* cancel,
                            const WriteEventFn& write_event,
                            std::map<std::string, std::string>& outputs,
                            const std::string& session_id) {
    std::string classifier_name = cfg.value("classifier", std::string(""));
    int max_select = cfg.value("max_select", 3);
    std::map<std::string, const Agent*> by_name;
    for (const auto& a : agents) by_name[a.name] = &a;
    if (classifier_name.empty() || !by_name.count(classifier_name)) {
        if (!agents.empty()) classifier_name = agents.front().name;
    }
    // Merge/classifier roles are not user-facing responders: `synthesis` is the
    // cascade merge step and `foreman` is the routing classifier. Routing a user
    // prompt to either yields a non-answer (and runs synthesis on the heavy shared
    // server, hitting the agent time budget). Keep them out of the routable set.
    auto is_non_routable = [](const std::string& n) {
        return n == "synthesis" || n == "foreman";
    };
    std::vector<std::string> choices;
    for (const auto& a : agents) {
        if (a.name == classifier_name || is_non_routable(a.name)) continue;
        choices.push_back(a.name);
    }
    // Degenerate swarm: nothing to route to besides the classifier — stream that
    // lone agent directly instead of classifying (which would yield empty output).
    if (choices.empty()) {
        write_event("selected", nlohmann::json({
            {"classifier", classifier_name},
            {"agents", std::vector<std::string>{classifier_name}},
            {"degenerate_single_agent", true}
        }).dump());
        std::vector<const Agent*> only;
        if (by_name.count(classifier_name)) only.push_back(by_name[classifier_name]);
        stream_parallel_agents(only, prompt, cancel, write_event, outputs, session_id);
        return;
    }
    std::string choices_csv;
    for (size_t i = 0; i < choices.size(); ++i) {
        if (i) choices_csv += ", ";
        choices_csv += choices[i];
    }
    std::string classifier_user =
        "Allowed agents: " + choices_csv + "\n\nUser request:\n" +
        prompt.text + "\n\nRespond with one line: SELECTED: <agents>.";
    std::string classifier_system =
        "You are a routing classifier. Pick exactly " + std::to_string(max_select) +
        " agents from the allowed list. Respond with exactly one line: "
        "SELECTED: <a>, <b>. No prose.";
    std::string raw;
    if (by_name.count(classifier_name)) {
        try {
            raw = call_agent_with_system(*by_name[classifier_name],
                classifier_system, classifier_user);
        } catch (const std::exception& e) {
            std::cerr << "❌ [router] classifier " << classifier_name << " failed: " << e.what() << std::endl;
            raw = "";
        }
    }
    std::unordered_set<std::string> valid_names;
    for (const auto& kv : by_name)
        if (!is_non_routable(kv.first)) valid_names.insert(kv.first);
    std::vector<std::string> picked = parse_router_selected_agents(
        raw, max_select, valid_names, classifier_name);
    // max_select is how many speakers the UI is built to show. A short or
    // unparseable classifier line used to leave a single agent, so the Session
    // screen looked like one chat bubble. Fill the rest from the roster.
    const int from_classifier = static_cast<int>(picked.size());
    if (from_classifier < max_select) {
        std::unordered_set<std::string> have(picked.begin(), picked.end());
        for (const auto& name : choices) {
            if (static_cast<int>(picked.size()) >= max_select) break;
            if (have.count(name)) continue;
            picked.push_back(name);
            have.insert(name);
        }
        std::cerr << "⚠️  [router] classifier returned " << from_classifier
                  << " of " << max_select << " agents; filled to "
                  << picked.size() << " from the roster." << std::endl;
    }
    write_event("selected", nlohmann::json({
        {"classifier", classifier_name}, {"agents", picked}
    }).dump());
    std::vector<const Agent*> selected_agents;
    for (const auto& n : picked) selected_agents.push_back(by_name[n]);
    stream_parallel_agents(selected_agents, prompt, cancel, write_event, outputs, session_id);
}
