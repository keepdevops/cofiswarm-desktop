#pragma once
// How much recalled text fits in front of a prompt.

#include "agent.h"
#include "json.hpp"

#include <functional>
#include <string>
#include <unordered_set>
#include <vector>

namespace recall_cap {

constexpr size_t kMinUsefulChars = 200;
constexpr const char* kNoRoom = "Not enough context to recall";
constexpr const char* kNobody = "No agent on the roster to recall for";
constexpr const char* kUnavailable = "Recall is unavailable";

/** The agents that would get the block: the targets if any, else those that answer
 *  in this mode (not its synthesizer or classifier, which get the prompt alone). */
std::vector<const Agent*> recipients(const std::vector<Agent>& agents, const std::string& mode,
                                     const nlohmann::json& cfg,
                                     const std::unordered_set<std::string>& targets);

/** Bytes of recalled text that fit every recipient along with its role and the whole
 *  prompt, at most rag::kContextBlockChars. 0 when that is too little to be useful. */
size_t max_chars(const std::vector<const Agent*>& recipients, const std::string& prompt);

/** The room the RAG block gets after the lessons block, which goes first: 0 when
 *  what is left is too little to be useful. */
inline size_t after_lessons(size_t room, size_t lessons_chars) {
    const size_t left = room > lessons_chars ? room - lessons_chars : 0;
    return left >= kMinUsefulChars ? left : 0;
}

/** wrap(with_block), or wrap(prompt) (logged) when the agent's role and the wrapped
 *  prompt together would overflow its slot or be cut by its max_input_tokens. The cap
 *  above cannot know what a stage adds: earlier output and scaffolding. */
std::string wrap_fitting(const Agent& agent, const std::string& with_block, const std::string& prompt,
                         const std::function<std::string(const std::string&)>& wrap =
                             [](const std::string& p) { return p; });

}  // namespace recall_cap
