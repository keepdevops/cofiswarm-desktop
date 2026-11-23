#pragma once
// A prompt and the recalled text that goes with it, kept apart so a synthesizer or
// classifier can be given the prompt alone.

#include <string>
#include <unordered_set>
#include <utility>

struct RecallPrompt {
    std::string text;                        // the user's prompt; never cut
    std::string block;                       // recalled text, or empty
    std::unordered_set<std::string> agents;  // who gets the block; empty = every agent

    RecallPrompt(std::string t = {}, std::string b = {}, std::unordered_set<std::string> a = {})
        : text(std::move(t)), block(std::move(b)), agents(std::move(a)) {}

    std::string for_agent(const std::string& name) const {
        if (block.empty() || (!agents.empty() && !agents.count(name))) return text;
        return block + text;
    }
};
