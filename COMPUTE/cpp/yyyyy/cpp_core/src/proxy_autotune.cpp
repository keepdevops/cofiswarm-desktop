#include "proxy_autotune.h"
#include "proxy_autotune_models.h"
#include "memory_budget_report.h"

#include <algorithm>
#include <string>

namespace autotune {
namespace {

using nlohmann::json;
using memory_budget::Group;
using memory_budget::Pool;
constexpr int kMaxIters = 12;

int floor_step(int n) {
    return std::max(kMinContext, (n / kCtxStep) * kCtxStep);
}

json* find_agent(json& agents, const std::string& name) {
    if (!agents.is_array()) return nullptr;
    for (auto& a : agents) {
        if (a.is_object() && a.value("name", "") == name) return &a;
    }
    return nullptr;
}

bool pinned(const json& a) { return a.value("context_pinned", false); }

int agent_ctx(const json& a) {
    return a.contains("context") && a["context"].is_number() ? a["context"].get<int>() : 0;
}

int ctx_cap(const json& a, int unset) {
    if (a.contains("ctx_cap") && a["ctx_cap"].is_number() && a["ctx_cap"].get<int>() > 0)
        return a["ctx_cap"].get<int>();
    return unset;
}

std::string agent_id(const json& a, const std::string& name) {
    const std::string id = a.value("id", "");
    return id.empty() ? name : id;
}

void sync_requested(std::vector<Group>& groups, json& agents) {
    for (auto& g : groups) {
        const int slots = std::max(1, g.slots > 0 ? g.slots : static_cast<int>(g.agents.size()));
        g.slots = slots;
        int cap = kDefaultCtxCap;
        int ctx = 0;
        for (const auto& name : g.agents) {
            json* a = find_agent(agents, name);
            if (!a) continue;
            ctx = std::max(ctx, agent_ctx(*a));
            cap = std::min(cap, ctx_cap(*a, kDefaultCtxCap));
        }
        g.requested_ctx = std::min(std::max(0, ctx) * slots, cap);
    }
}

json report_of(const std::vector<Group>& groups, const std::map<std::string, Pool>& pools) {
    return memory_budget::report(memory_budget::plan_memory_budget(groups, pools), pools, groups);
}

json pack(const json& agents, const json& orig, const json& budget, const std::string& reason) {
    json tuned = json::object();
    if (orig.is_array() && agents.is_array()) {
        for (size_t i = 0; i < agents.size() && i < orig.size(); ++i) {
            if (!agents[i].is_object() || !orig[i].is_object()) continue;
            json change = json::object();
            if (agent_ctx(agents[i]) != agent_ctx(orig[i]) && agent_ctx(agents[i]) > 0)
                change["context"] = agent_ctx(agents[i]);
            const std::string m = agents[i].value("model", "");
            if (m != orig[i].value("model", "") && !m.empty()) change["model"] = m;
            if (change.empty()) continue;
            tuned[agent_id(agents[i], agents[i].value("name", ""))] = change;
        }
    }
    return {{"tuned", tuned},
            {"landing_gb", budget.value("projected_gb", 0.0)},
            {"band", budget.value("band", "low")},
            {"reason", reason}};
}

bool over_low(const json& b) {
    return b.value("host_known", false) && b.value("band", std::string("low")) != "low";
}

bool shrink_once(std::vector<Group>& groups, json& agents, const json& budget) {
    const double usable = budget.value("budget_gb", 0.0);
    const double projected = budget.value("projected_gb", 0.0);
    if (usable <= 0 || projected <= 0) return false;
    const double f = std::min(1.0, std::max(0.0, (usable * memory_budget::kBandMediumRatio) / projected));
    bool changed = false;
    for (auto& g : groups) {
        const int slots = std::max(1, g.slots);
        const int per = std::max(1, g.requested_ctx / slots);
        const int next = floor_step(static_cast<int>(std::floor(per * f)));
        if (next >= per) continue;
        for (const auto& name : g.agents) {
            json* a = find_agent(agents, name);
            if (!a || pinned(*a)) continue;
            if (agent_ctx(*a) <= next) continue;
            (*a)["context"] = next;
            changed = true;
        }
    }
    if (changed) sync_requested(groups, agents);
    return changed;
}

bool swap_once(std::vector<Group>& groups, json& agents, const json& models) {
    std::vector<size_t> order(groups.size());
    for (size_t i = 0; i < groups.size(); ++i) order[i] = i;
    std::sort(order.begin(), order.end(), [&](size_t a, size_t b) {
        return groups[a].weight_bytes > groups[b].weight_bytes;
    });
    for (size_t i : order) {
        Group& g = groups[i];
        bool any_pinned = false;
        for (const auto& name : g.agents) {
            json* a = find_agent(agents, name);
            if (a && pinned(*a)) any_pinned = true;
        }
        if (any_pinned) continue;  // a pinned agent keeps its model; the group is one file
        const auto cands = smaller_models(g.backend, g.model, g.weight_bytes, models);
        if (cands.empty()) continue;
        const std::string& path = cands.front();
        g.model = path;
        g.weight_bytes = model_bytes(models, path);
        for (const auto& name : g.agents) {
            json* a = find_agent(agents, name);
            if (a) (*a)["model"] = path;
        }
        return true;
    }
    return false;
}

json fill_run(json agents, std::vector<Group> groups,
              const std::map<std::string, Pool>& pools, const json& orig) {
    json budget = report_of(groups, pools);
    if (!budget.value("host_known", false))
        return pack(agents, orig, budget, "map not in yet");
    if (over_low(budget)) return pack(agents, orig, budget, "");
    for (int i = 0; i < kMaxIters; ++i) {
        bool changed = false;
        for (auto& g : groups) {
            const int slots = std::max(1, g.slots);
            int cap = kFillCap;
            for (const auto& name : g.agents) {
                json* a = find_agent(agents, name);
                if (a) cap = std::min(cap, ctx_cap(*a, kFillCap));
            }
            const int ceiling = floor_step(cap / slots);
            for (const auto& name : g.agents) {
                json* a = find_agent(agents, name);
                if (!a || pinned(*a) || agent_ctx(*a) > 0) continue;
                (*a)["context"] = ceiling;
                changed = true;
            }
        }
        if (!changed) break;
        sync_requested(groups, agents);
        json next = report_of(groups, pools);
        if (over_low(next)) break;
        budget = next;
    }
    // If the last raise went over, the previous budget is kept; tuned still
    // records the last set context. A single step from 0 is always ≤ ceiling.
    return pack(agents, orig, report_of(groups, pools), "");
}

}  // namespace

json propose(const json& agents_in, const std::vector<Group>& groups_in,
             const std::map<std::string, Pool>& pools, const json& models,
             const std::string& mode) {
    json agents = agents_in.is_array() ? agents_in : json::array();
    if (agents.empty()) {
        return {{"tuned", json::object()}, {"landing_gb", 0.0}, {"band", "low"},
                {"reason", "no agents left in the plan"}};
    }
    const json orig = agents;
    std::vector<Group> groups = groups_in;
    sync_requested(groups, agents);
    if (mode == "fill") return fill_run(agents, groups, pools, orig);

    json budget = report_of(groups, pools);
    if (!budget.value("host_known", false))
        return pack(agents, orig, budget, "map not in yet");
    if (!over_low(budget))
        return pack(agents, orig, budget, "already within budget");

    for (int i = 0; i < kMaxIters; ++i) {
        if (!over_low(budget)) break;
        if (shrink_once(groups, agents, budget)) {
            budget = report_of(groups, pools);
            continue;
        }
        if (!swap_once(groups, agents, models)) break;
        sync_requested(groups, agents);
        budget = report_of(groups, pools);
    }
    budget = report_of(groups, pools);
    json out = pack(agents, orig, budget, over_low(budget) ? "no smaller model" : "");
    if (over_low(budget) && out["tuned"].empty())
        out["reason"] = "no smaller model";
    return out;
}

}  // namespace autotune
