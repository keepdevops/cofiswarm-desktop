#include "recall_cap.h"

#include "rag_client.h"
#include "synthesis_budget.h"

#include <algorithm>
#include <iostream>

namespace recall_cap {

namespace {
std::string name_in(const nlohmann::json& cfg, const char* key) {
    const auto it = cfg.is_object() ? cfg.find(key) : cfg.end();
    return it != cfg.end() && it->is_string() ? it->get<std::string>() : std::string();
}
// slot_prompt_chars reads a window under 512 as unset.
size_t slot_chars(const Agent& a) {
    return a.context_window > 0 && a.context_window < 512 ? 0 : synthesis_budget::slot_prompt_chars(&a);
}
}  // namespace

std::vector<const Agent*> recipients(const std::vector<Agent>& agents, const std::string& mode,
                                     const nlohmann::json& cfg,
                                     const std::unordered_set<std::string>& targets) {
    // flat has no reducer: an agent named as its synthesizer answers like the rest.
    const std::string skip = mode == "router" ? name_in(cfg, "classifier")
                           : mode == "flat"   ? std::string()
                                              : name_in(cfg, "synthesizer");
    std::vector<const Agent*> answering, targeted;
    for (const auto& a : agents) {
        if (targets.count(a.name)) targeted.push_back(&a);
        if (a.name != skip) answering.push_back(&a);
    }
    if (!targets.empty()) return targeted;
    if (answering.empty())  // only the classifier is left, and it answers itself
        for (const auto& a : agents) answering.push_back(&a);
    return answering;
}

size_t max_chars(const std::vector<const Agent*>& recipients, const std::string& prompt) {
    if (recipients.empty()) return 0;
    size_t room = rag::kContextBlockChars;
    const Agent* smallest = nullptr;
    for (const Agent* a : recipients) {
        const size_t total = slot_chars(*a);
        const size_t used = a->system_prompt.size() + prompt.size();
        size_t left = total > used ? total - used : 0;
        if (a->max_input_tokens > 0) {  // a hard cut from the end, where the prompt is
            const size_t cut = static_cast<size_t>(a->max_input_tokens) * 4;
            left = std::min(left, cut > prompt.size() ? cut - prompt.size() : 0);
        }
        if (left < room) { room = left; smallest = a; }
    }
    if (room >= kMinUsefulChars) return room;
    std::cerr << "[rag] no room to recall: " << smallest->name << " has " << room
              << " characters left (context " << smallest->context_window << ")" << std::endl;
    return 0;
}

std::string wrap_fitting(const Agent& agent, const std::string& with_block, const std::string& prompt,
                         const std::function<std::string(const std::string&)>& wrap) {
    std::string full = wrap(with_block);
    if (with_block == prompt) return full;  // no recalled text: not ours to change
    const bool slot_ok = agent.system_prompt.size() + full.size() <= slot_chars(agent);
    const bool input_ok = agent.max_input_tokens <= 0
        || full.size() <= static_cast<size_t>(agent.max_input_tokens) * 4;
    if (slot_ok && input_ok) return full;
    std::cerr << "[rag] recalled text dropped from " << agent.name << "'s prompt: " << full.size()
              << " characters do not fit" << std::endl;
    return wrap(prompt);
}

}  // namespace recall_cap
