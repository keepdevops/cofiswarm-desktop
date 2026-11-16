#pragma once
// The ?ports= list of GET /api/logs. A token too long for an int used to throw
// from std::stoi (HTTP 500) and a non-port token was skipped without a word;
// both are now a refusal naming the token.

#include <set>
#include <sstream>
#include <string>
#include <vector>

namespace proxy_logs {

inline constexpr size_t kMaxPorts = 10;

// True with `out` holding up to kMaxPorts distinct ports in request order;
// false with `bad` set to the first token that is not a port 1–65535.
inline bool parse_ports(const std::string& raw, std::vector<int>& out, std::string& bad) {
    out.clear();
    // getline yields nothing after a final ',', so one appended ',' makes a
    // trailing comma in `raw` come out as an empty (refused) token.
    std::istringstream ss(raw + ",");
    std::string tok;
    std::set<int> seen;
    while (std::getline(ss, tok, ',')) {
        const auto b = tok.find_first_not_of(' '), e = tok.find_last_not_of(' ');
        tok = b == std::string::npos ? std::string() : tok.substr(b, e - b + 1);
        const bool digits = !tok.empty() && tok.size() <= 5
                            && tok.find_first_not_of("0123456789") == std::string::npos;
        const int port = digits ? std::stoi(tok) : 0;
        if (port < 1 || port > 65535) { bad = tok.empty() ? "(empty)" : tok; return false; }
        if (out.size() < kMaxPorts && seen.insert(port).second) out.push_back(port);
    }
    return true;
}

} // namespace proxy_logs
