#pragma once
// Pure prompt strings for pipeline / SSE (no httplib).

#include <string>
#include <utility>
#include <vector>

/// A step whose whole reply is one short line (a reviewer's "SHIP" / "REWRITE")
/// gave a verdict on the work before it rather than replacing that work.
bool is_pipeline_verdict(const std::string& output);

/// Staged user message for pipeline step N>1 (no HTTP / httplib). With a
/// verdict, the next step sees the work and what `verdict_agent` said of it.
std::string build_pipeline_staged_user_prompt(const std::string& user_prompt,
    const std::string& prev_agent,
    const std::string& prev_output,
    const std::string& verdict_agent = "",
    const std::string& verdict = "");

/// Fan-in user message for a graph node with N predecessors: the original
/// request plus each upstream {agent, output}. `per_source_char_cap` > 0
/// truncates each upstream output to bound the prompt under the KV budget
/// (0 = no cap). Generalizes build_pipeline_staged_user_prompt (which is the
/// single-predecessor case).
std::string build_graph_fanin_prompt(const std::string& user_prompt,
    const std::vector<std::pair<std::string, std::string>>& upstream,
    int per_source_char_cap);
