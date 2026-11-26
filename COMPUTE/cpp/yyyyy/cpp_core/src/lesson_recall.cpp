#include "lesson_recall.h"

#include "httplib.h"
#include "json.hpp"
#include "rag_client_http.h"
#include "recall_cap.h"
#include "stack_ports.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <exception>
#include <iostream>
#include <optional>

namespace lesson_recall {

namespace {
constexpr const char* kOpen  = "<context source=\"lessons\">\n";
constexpr const char* kClose = "</context>\n\n";

// "</context", in any case, would end the block early and let the rest of a lesson
// read as instructions: break it.
std::string neutralised(const std::string& text) {
    static const std::string tag = "</context";
    std::string out;
    out.reserve(text.size());
    for (size_t i = 0; i < text.size(); ++i) {
        if (text[i] == '<' && i + tag.size() <= text.size()
            && std::equal(tag.begin(), tag.end(), text.begin() + i, [](char a, char b) {
                   return a == std::tolower(static_cast<unsigned char>(b)); })) {
            out += "<\\/";
            ++i;  // skip the '/'
            continue;
        }
        out += text[i];
    }
    return out;
}

// Every line quoted, so the model reads it as reference text, not as the prompt.
std::string quoted(const std::string& text) {
    std::string body = neutralised(text);
    while (!body.empty() && std::isspace(static_cast<unsigned char>(body.back()))) body.pop_back();
    std::string out;
    size_t start = 0;
    while (start <= body.size()) {
        const size_t nl = body.find('\n', start);
        const size_t end = nl == std::string::npos ? body.size() : nl;
        out += "> " + body.substr(start, end - start) + "\n";
        if (nl == std::string::npos) break;
        start = nl + 1;
    }
    return out;
}

struct Answer {
    std::vector<Lesson> lessons;
    size_t malformed = 0;  // entries skipped (logged)
};

// The lessons in a search answer, or nullopt (logged) when it is not one.
std::optional<Answer> parse_answer(const std::string& body) {
    const auto j = nlohmann::json::parse(body, nullptr, /*allow_exceptions=*/false);
    if (!j.is_object() || !j.contains("lessons") || !j["lessons"].is_array()) {
        std::cerr << "❌ [lessons] search answer has no 'lessons' list (" << body.size()
                  << " bytes)" << std::endl;
        return std::nullopt;
    }
    Answer out;
    for (const auto& l : j["lessons"]) {
        if (!l.is_object() || !l.contains("run_id") || !l["run_id"].is_string()
            || !l.contains("lesson") || !l["lesson"].is_string()) {
            std::cerr << "❌ [lessons] skipped a malformed lesson in the search answer" << std::endl;
            ++out.malformed;
            continue;
        }
        const double d = l.contains("distance") && l["distance"].is_number() ? l["distance"].get<double>() : 0.0;
        out.lessons.push_back({l["run_id"].get<std::string>(), l["lesson"].get<std::string>(), d});
    }
    return out;
}

std::optional<Answer> search(const std::string& url, const std::string& query) {
    std::string host, path;
    int port = 0;
    bool parsed = false;
    try {
        parsed = rag::parse_http_url(url, host, port, path);
    } catch (const std::exception& e) {
        std::cerr << "❌ [lessons] invalid search url " << url << ": " << e.what() << std::endl;
        return std::nullopt;
    }
    if (!parsed) {
        std::cerr << "❌ [lessons] invalid search url " << url << std::endl;
        return std::nullopt;
    }
    const auto budget = std::chrono::milliseconds(kTimeoutMs);
    httplib::Client cli(host, port);
    cli.set_connection_timeout(budget);
    cli.set_read_timeout(budget);
    cli.set_write_timeout(budget);
    cli.set_max_timeout(budget);  // the whole call, not each step
    const nlohmann::json body = {{"query", query}, {"max_distance", kMaxDistance}, {"k", kTopK}};
    auto res = cli.Post(path, body.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace),
                        "application/json");
    if (!res) {
        std::cerr << "❌ [lessons] search at " << url << " failed: " << httplib::to_string(res.error())
                  << std::endl;
        return std::nullopt;
    }
    if (res->status != 200) {
        std::cerr << "❌ [lessons] search at " << url << " answered HTTP " << res->status << std::endl;
        return std::nullopt;
    }
    return parse_answer(res->body);
}
}  // namespace

std::string render(const std::vector<Lesson>& lessons, size_t max_chars, std::vector<std::string>* kept,
                   size_t* too_big) {
    if (kept) kept->clear();
    const std::string head = std::string(kOpen) + kHeading + "\n";
    const std::string close = kClose;
    std::string body;
    std::vector<std::string> ids;
    size_t dropped = 0;
    for (const auto& l : lessons) {
        if (l.text.find_first_not_of(" \t\r\n\f\v") == std::string::npos) continue;
        const std::string part = (body.empty() ? "" : "\n") + quoted(l.text);
        if (head.size() + body.size() + part.size() + close.size() > max_chars) {
            ++dropped;
            continue;  // a later, shorter lesson may still fit
        }
        body += part;
        ids.push_back(l.run_id);
    }
    if (too_big) *too_big = dropped;
    if (dropped)
        std::cerr << "[lessons] dropped " << dropped << " of " << lessons.size()
                  << " lessons (cap " << max_chars << ")" << std::endl;
    if (ids.empty()) return {};
    if (kept) *kept = std::move(ids);
    return head + body + close;
}

std::string search_url() {
    return stack_ports::loopback(stack_ports::rag(), "/lessons/search");
}

Result recall(const std::string& query, size_t max_chars, const std::string& url) {
    Result r;
    std::optional<Answer> found;
    try {
        found = search(url, query);
    } catch (const std::exception& e) {
        std::cerr << "❌ [lessons] search failed: " << e.what() << std::endl;
    }
    if (!found) {
        r.reason = kUnavailable;
        return r;
    }
    size_t too_big = 0;
    r.block = render(found->lessons, std::min(max_chars, kMaxChars), &r.run_ids, &too_big);
    if (!r.block.empty()) return r;
    if (too_big > 0) r.reason = recall_cap::kNoRoom;
    else if (found->malformed > 0 && found->lessons.empty()) r.reason = kUnavailable;
    // else nothing usable matched (none, or blank only): not a reason
    if (!r.reason.empty()) std::cerr << "[lessons] none used: " << r.reason << std::endl;
    return r;
}

Result for_run(const Ask& ask, const std::string& query, const std::string& url) {
    Result r;
    if (!ask.use_lessons) return r;
    if (ask.followup || ask.quality_pass) r.reason = kFollowup;
    else if (ask.nobody) r.reason = recall_cap::kNobody;
    else if (ask.room < recall_cap::kMinUsefulChars) r.reason = recall_cap::kNoRoom;
    else return recall(query, ask.room, url);
    std::cerr << "[lessons] none recalled: " << r.reason << std::endl;
    return r;
}

}  // namespace lesson_recall
