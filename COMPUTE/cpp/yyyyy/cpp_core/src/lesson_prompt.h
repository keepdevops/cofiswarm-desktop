#pragma once
// What the lesson writer is asked, and what is kept of its reply. Pure: no I/O.
//   build(prompt, answer)  the request and the accepted answer under one instruction,
//                          both cut to fit max_chars bytes (on a character boundary)
//   clean(reply)           the lesson, trimmed and capped at kMaxLesson bytes on a
//                          sentence end; nothing for NONE, a bare verdict or a blank reply

#include "graph_verdict.h"

#include <algorithm>
#include <cctype>
#include <cstddef>
#include <optional>
#include <string>

namespace lesson_prompt {

inline constexpr const char* kInstruction =
    "Write one lesson, at most 3 sentences, that would help answer a similar request. "
    "State the approach that worked. Do not repeat the answer. If nothing is reusable, reply NONE.";
// The sidecar takes at most 600 characters (lessons_request.MAX_LESSON_CHARS); bytes are never fewer.
inline constexpr size_t kMaxLesson = 600;

namespace detail {
inline constexpr const char* kCut = "\xE2\x80\xA6";  // "…"

// The longest prefix of s of at most n bytes that ends on a character boundary.
inline std::string utf8_prefix(const std::string& s, size_t n) {
    if (s.size() <= n) return s;
    size_t end = n;
    while (end > 0 && (static_cast<unsigned char>(s[end]) & 0xC0) == 0x80) --end;
    return s.substr(0, end);
}

// s in at most n bytes, marked with "…" when it was cut.
inline std::string fitted(const std::string& s, size_t n) {
    if (s.size() <= n) return s;
    if (n < 3) return "";
    return utf8_prefix(s, n - 3) + kCut;
}

inline std::string trim(const std::string& s) {
    const size_t a = s.find_first_not_of(" \t\r\n\f\v");
    if (a == std::string::npos) return "";
    return s.substr(a, s.find_last_not_of(" \t\r\n\f\v") - a + 1);
}
}  // namespace detail

inline std::string build(const std::string& prompt, const std::string& final_answer,
                         size_t max_chars = 4000) {
    const std::string head = std::string(kInstruction) + "\n\nRequest:\n";
    const std::string mid = "\n\nAccepted answer:\n";
    if (max_chars <= head.size() + mid.size()) return detail::utf8_prefix(head + mid, max_chars);
    const size_t room = max_chars - head.size() - mid.size();
    // Half each, and a short one leaves the rest to the other.
    const size_t p_room = std::min(prompt.size(), std::max(room / 2, room - std::min(room, final_answer.size())));
    const std::string p = detail::fitted(prompt, p_room);
    return head + p + mid + detail::fitted(final_answer, room - p.size());
}

inline std::optional<std::string> clean(const std::string& reply) {
    std::string t = detail::trim(graph_verdict::without_think(reply));
    if (t.empty()) return std::nullopt;
    std::string word = graph_verdict::trimmed(t);
    if (!word.empty() && word.back() == '.') word = graph_verdict::trimmed(word.substr(0, word.size() - 1));
    for (char& c : word) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
    if (word == "NONE" || word.empty()) return std::nullopt;
    if (graph_verdict::is_bare(t)) return std::nullopt;  // "SHIP." is a verdict, not a lesson
    if (t.size() <= kMaxLesson) return t;
    size_t end = std::string::npos;  // just past the last sentence end that fits
    for (size_t i = 0; i < kMaxLesson; ++i) {
        const char c = t[i];
        if ((c == '.' || c == '!' || c == '?')
            && (i + 1 == t.size() || std::isspace(static_cast<unsigned char>(t[i + 1]))))
            end = i + 1;
    }
    t = end != std::string::npos ? t.substr(0, end) : detail::trim(detail::utf8_prefix(t, kMaxLesson));
    if (t.empty()) return std::nullopt;
    return t;
}

}  // namespace lesson_prompt
