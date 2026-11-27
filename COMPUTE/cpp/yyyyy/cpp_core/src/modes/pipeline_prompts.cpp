#include "pipeline_prompts.h"

#include <cctype>

const char* const kReviewTask =
    "Reply with the single word SHIP and nothing else if acceptable, "
    "otherwise REWRITE followed by specific critiques.";

namespace {

// `word` in `text` with no letter, digit or underscore on either side.
bool has_whole_word(const std::string& text, const std::string& word) {
    auto inside = [](char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; };
    for (size_t at = text.find(word); at != std::string::npos; at = text.find(word, at + 1)) {
        const size_t end = at + word.size();
        if ((at == 0 || !inside(text[at - 1])) && (end == text.size() || !inside(text[end]))) return true;
    }
    return false;
}

}  // namespace

bool asks_for_verdict(const std::string& system_prompt) {
    return has_whole_word(system_prompt, "SHIP") && has_whole_word(system_prompt, "REWRITE");
}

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
        const std::string& verdict,
        bool review) {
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
    out += review ? kReviewTask : "Continue the pipeline.";
    return out;
}

std::string build_graph_fanin_prompt(const std::string& user_prompt,
        const std::vector<std::pair<std::string, std::string>>& upstream,
        int per_source_char_cap,
        bool review) {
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
    out += "\n";
    out += review ? kReviewTask : "Using the upstream results above, produce your contribution.";
    return out;
}
