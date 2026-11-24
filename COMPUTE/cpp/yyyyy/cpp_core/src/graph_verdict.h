#pragma once

#include <cctype>
#include <map>
#include <set>
#include <string>
#include <utility>
#include <vector>

// Early stop for cyclic graph runs: a SHIP in every separate loop, from a node
// that was shown that loop's work, ends the rounds, and a REWRITE in any loop keeps
// them going. Pure functions; the round loop is in coordinator_routes_architect_stream_graph.cpp.
namespace graph_verdict {

enum class Verdict { None, Ship, Rewrite };

// The whitespace and markdown / quote marks models put round a word.
inline constexpr const char* kMarks = " \t\r\n\f\v*_\"'`";

inline std::string trimmed(const std::string& s) {
    const size_t first = s.find_first_not_of(kMarks);
    if (first == std::string::npos) return "";
    return s.substr(first, s.find_last_not_of(kMarks) - first + 1);
}

// The reply after one leading <think>…</think> block; empty when it never closes.
inline std::string without_think(const std::string& s) {
    static const std::string kOpen = "<think>", kClose = "</think>";
    const size_t first = s.find_first_not_of(" \t\r\n\f\v");
    if (first == std::string::npos || s.compare(first, kOpen.size(), kOpen) != 0) return s;
    const size_t close = s.find(kClose, first + kOpen.size());
    return close == std::string::npos ? "" : s.substr(close + kClose.size());
}

inline size_t skip_digits(const std::string& t, size_t i) {
    while (i < t.size() && t[i] >= '0' && t[i] <= '9') ++i;
    return i;
}

// Where the first word starts in an uppercased reply, past headings, quotes,
// bullets, list numbers, opening brackets, curly quotes and one "VERDICT:".
inline size_t first_word(const std::string& t) {
    static const std::string kSkip = std::string(kMarks) + "#>-+([{", kLabel = "VERDICT";
    bool labelled = false;
    size_t i = 0;
    while (i < t.size()) {
        if (kSkip.find(t[i]) != std::string::npos) { ++i; continue; }
        // U+2018, 2019, 201C and 201D: single and double curly quotes.
        if (t.compare(i, 2, "\xE2\x80") == 0 && i + 2 < t.size()
            && std::string("\x98\x99\x9C\x9D").find(t[i + 2]) != std::string::npos) { i += 3; continue; }
        const size_t number = skip_digits(t, i);
        if (number > i && number < t.size() && (t[number] == '.' || t[number] == ')')) { i = number + 1; continue; }
        if (!labelled && t.compare(i, kLabel.size(), kLabel) == 0) {
            const size_t colon = t.find_first_not_of(kMarks, i + kLabel.size());
            if (colon != std::string::npos && t[colon] == ':') { labelled = true; i = colon + 1; continue; }
        }
        break;
    }
    return i;
}

// SHIP only when it is the whole reply ("SHIP after fixing X" is not a pass).
// REWRITE when it is the first word, because the reasons follow it. Decoration
// in front never costs a REWRITE its veto, and never earns a SHIP.
inline Verdict parse(const std::string& reply) {
    std::string t = trimmed(without_think(reply));
    for (char& c : t)
        if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 'a' + 'A');

    const size_t start = first_word(t);
    size_t end = start;
    while (end < t.size() && std::isalnum(static_cast<unsigned char>(t[end]))) ++end;
    if (t.compare(start, end - start, "REWRITE") == 0) return Verdict::Rewrite;

    if (!t.empty() && (t.back() == '.' || t.back() == '!')) {
        t.pop_back();
        t = trimmed(t);  // "**SHIP**." keeps its marks inside the full stop
    }
    return t == "SHIP" ? Verdict::Ship : Verdict::None;
}

// Whether SHIP or REWRITE is the whole reply, under parse()'s trimming: nothing in
// it to remember. Mirrored by is_bare_verdict (modes/_helpers/verdict.py).
inline bool is_bare(const std::string& reply) {
    std::string t = trimmed(without_think(reply));
    if (!t.empty() && (t.back() == '.' || t.back() == '!')) {
        t.pop_back();
        t = trimmed(t);
    }
    for (char& c : t)
        if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 'a' + 'A');
    return t == "SHIP" || t == "REWRITE";
}

// Whether there is nothing in an upstream output for a critic to judge.
inline bool is_blank(const std::string& s) {
    return s.find_first_not_of(" \t\r\n\f\v") == std::string::npos;
}

// Whether `name` was shown the work of a node in `loop`.
inline bool shown_by(const std::set<std::string>& loop,
                     const std::map<std::string, std::set<std::string>>& shown,
                     const std::string& name) {
    const auto it = shown.find(name);
    if (it == shown.end()) return false;
    for (const auto& from : it->second)
        if (loop.count(from)) return true;
    return false;
}

// `outputs` are the replies of the round just finished, and `shown` maps a
// node to the upstream nodes whose work (not blank, not a SHIP) was in its prompt
// this round. Every loop needs a SHIP from a node shown work from that same loop
// (without it the node has judged nothing the loop made). A REWRITE from any
// loop node keeps all the loops going, whatever it was shown. A node with no
// reply has no verdict, and nodes outside every loop have no say.
inline bool should_stop(const std::map<std::string, std::string>& outputs,
                        const std::set<std::set<std::string>>& loops,
                        const std::map<std::string, std::set<std::string>>& shown) {
    size_t shipped = 0;
    for (const auto& loop : loops) {
        bool ship = false;
        for (const auto& name : loop) {
            const auto it = outputs.find(name);
            if (it == outputs.end()) continue;
            const Verdict v = parse(it->second);
            if (v == Verdict::Rewrite) return false;
            if (v == Verdict::Ship && shown_by(loop, shown, name)) ship = true;
        }
        if (ship) ++shipped;
    }
    return !loops.empty() && shipped == loops.size();
}

inline std::set<std::string> reachable(const std::map<std::string, std::vector<std::string>>& edges,
                                       const std::string& from) {
    std::set<std::string> seen{from};
    std::vector<std::string> todo{from};
    while (!todo.empty()) {
        const std::string n = todo.back();
        todo.pop_back();
        const auto it = edges.find(n);
        if (it == edges.end()) continue;
        for (const auto& next : it->second)
            if (seen.insert(next).second) todo.push_back(next);
    }
    return seen;
}

// The separate loops, each the nodes of one strongly connected component: those
// on a path from a back-edge's target to its source. `succ` holds all edges,
// back-edges included, so nested and overlapping loops come out as one, while
// loops joined by a one-way edge stay two.
inline std::set<std::set<std::string>> loops(
    const std::map<std::string, std::vector<std::string>>& succ,
    const std::set<std::pair<std::string, std::string>>& back_edges) {
    std::map<std::string, std::vector<std::string>> pred;
    for (const auto& kv : succ)
        for (const auto& to : kv.second) pred[to].push_back(kv.first);

    std::set<std::set<std::string>> found;
    for (const auto& [source, target] : back_edges) {
        const std::set<std::string> down = reachable(succ, target);
        const std::set<std::string> up = reachable(pred, source);
        std::set<std::string> loop;
        for (const auto& n : down)
            if (up.count(n)) loop.insert(n);
        found.insert(loop);
    }
    return found;
}

}  // namespace graph_verdict
