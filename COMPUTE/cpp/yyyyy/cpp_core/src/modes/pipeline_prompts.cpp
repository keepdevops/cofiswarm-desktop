#include "pipeline_prompts.h"

bool is_pipeline_verdict(const std::string& output) {
    const size_t b = output.find_first_not_of(" \t\r\n");
    if (b == std::string::npos) return false;
    const size_t e = output.find_last_not_of(" \t\r\n");
    const std::string t = output.substr(b, e - b + 1);
    return t.size() <= 40 && t.find('\n') == std::string::npos;
}

std::string build_pipeline_staged_user_prompt(const std::string& user_prompt,
        const std::string& prev_agent,
        const std::string& prev_output,
        const std::string& verdict_agent,
        const std::string& verdict) {
    std::string out;
    out.reserve(user_prompt.size() + prev_output.size() + verdict.size() + 200);
    out += "Original user request:\n<<<\n";
    out += user_prompt;
    out += "\n>>>\n\nPrevious step (";
    out += prev_agent;
    out += ") produced:\n<<<\n";
    out += prev_output;
    out += "\n>>>\n\n";
    if (!verdict.empty()) {
        out += "Then " + verdict_agent + " gave this verdict on it:\n<<<\n" + verdict + "\n>>>\n\n";
    }
    out += "Continue the pipeline.";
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
