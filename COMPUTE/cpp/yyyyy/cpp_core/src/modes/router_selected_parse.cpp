#include "router_selected_parse.h"

#include <cctype>

namespace {

std::string lower_copy(std::string s) {
    for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

void trim_token(std::string& token) {
    while (!token.empty() && std::isspace(static_cast<unsigned char>(token.front())))
        token.erase(token.begin());
    while (!token.empty() && (std::isspace(static_cast<unsigned char>(token.back()))
                              || token.back() == '.'))
        token.pop_back();
}

}  // namespace

std::vector<std::string> parse_router_selected_agents(const std::string& raw,
        int max_select,
        const std::unordered_set<std::string>& valid_names,
        const std::string& classifier_name) {
    std::vector<std::string> picked;
    if (max_select <= 0) return picked;
    // The 1B foreman often drops the D or the colon ("SELECT architect").
    // Match the keyword case-insensitively, then read names from the original
    // line so a following "max_tokens=…" word is not treated as an agent.
    const std::string folded = lower_copy(raw);
    size_t pos = folded.find("selected:");
    size_t skip = 9;
    if (pos == std::string::npos) {
        pos = folded.find("select:");
        skip = 7;
    }
    if (pos == std::string::npos) {
        pos = folded.find("select ");
        skip = 7;
    }
    if (pos == std::string::npos) return picked;

    std::string tail = raw.substr(pos + skip);
    const auto eol = tail.find('\n');
    if (eol != std::string::npos) tail = tail.substr(0, eol);

    std::string token;
    auto flush = [&]() {
        trim_token(token);
        const std::string key = lower_copy(token);
        token.clear();
        if (key.empty() || key == classifier_name || !valid_names.count(key)) return;
        for (const auto& have : picked) if (have == key) return;
        picked.push_back(key);
    };
    for (char c : tail) {
        if (c == ',' || std::isspace(static_cast<unsigned char>(c))) {
            flush();
            if ((int)picked.size() >= max_select) return picked;
        } else {
            token += c;
        }
    }
    flush();
    if ((int)picked.size() > max_select) picked.resize(static_cast<size_t>(max_select));
    return picked;
}
