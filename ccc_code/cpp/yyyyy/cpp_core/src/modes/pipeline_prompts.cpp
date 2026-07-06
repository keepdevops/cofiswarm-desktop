#include "pipeline_prompts.h"

std::string build_pipeline_staged_user_prompt(const std::string& user_prompt,
        const std::string& prev_agent,
        const std::string& prev_output) {
    std::string out;
    out.reserve(user_prompt.size() + prev_output.size() + 160);
    out += "Original user request:\n<<<\n";
    out += user_prompt;
    out += "\n>>>\n\nPrevious step (";
    out += prev_agent;
    out += ") produced:\n<<<\n";
    out += prev_output;
    out += "\n>>>\n\nContinue the pipeline.";
    return out;
}

std::string build_graph_fanin_prompt(const std::string& user_prompt,
        const std::vector<std::pair<std::string, std::string>>& upstream,
        int per_source_char_cap) {
    std::string out;
    out += "Original user request:\n<<<\n";
    out += user_prompt;
    out += "\n>>>\n\nUpstream results feeding this step:\n";
    for (const auto& [name, output] : upstream) {
        out += "\n[";
        out += name;
        out += "] produced:\n<<<\n";
        if (per_source_char_cap > 0
            && output.size() > static_cast<size_t>(per_source_char_cap)) {
            out.append(output, 0, static_cast<size_t>(per_source_char_cap));
            out += "\n… [truncated]";
        } else {
            out += output;
        }
        out += "\n>>>\n";
    }
    out += "\nUsing the upstream results above, produce your contribution.";
    return out;
}
