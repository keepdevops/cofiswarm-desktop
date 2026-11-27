#include "coordinator_routes_lessons_list.h"

#include "coordinator_context.h"
#include "lesson_sidecar.h"

#include <atomic>
#include <chrono>
#include <exception>
#include <iostream>
#include <memory>
#include <string>

namespace {

using nlohmann::json;

constexpr std::chrono::milliseconds kDeleteWait{30000};
// A delete with no answer may still land (the sidecar applies it once it wakes).
constexpr const char* kDeleteMaybe = "the lessons store did not answer; the lesson may still be deleted";
constexpr size_t kMaxIdChars = 200;  // lessons_request.MAX_ID_CHARS

std::string shown(const std::string& text) {
    return json(text).dump(-1, ' ', true, json::error_handler_t::replace);
}

void answer(httplib::Response& res, int status, const json& body) {
    res.status = status;
    res.set_content(body.dump(-1, ' ', false, json::error_handler_t::replace), "application/json");
}

// 1 to 9 digits: the sidecar bounds the value; this only keeps the query well formed.
bool is_count(const std::string& v) {
    if (v.empty() || v.size() > 9) return false;
    for (char c : v)
        if (c < '0' || c > '9') return false;
    return true;
}

// A failed sidecar call, answered and logged once.
void relay_failure(httplib::Response& res, const char* what, const lesson_sidecar::Reply& r,
                   const char* unanswered = "the lessons store did not answer") {
    const int status = r.timed_out ? 504 : 502;
    std::cerr << "❌ [lessons] " << what << " failed (" << r.error << ")" << std::endl;
    answer(res, status, {{"error", r.timed_out ? std::string(unanswered)
                                               : std::string("the lessons store failed: ") + what}});
}

// The sidecar's JSON object, or a logged 502.
void relay_body(httplib::Response& res, const char* what, const lesson_sidecar::Reply& r) {
    json body = json::parse(r.body, nullptr, false);
    if (!body.is_object()) {
        std::cerr << "❌ [lessons] " << what << ": the lessons store sent no JSON object" << std::endl;
        return answer(res, 502, {{"error", "the lessons store sent an unreadable answer"}});
    }
    answer(res, 200, body);
}

void list(const httplib::Request& req, httplib::Response& res) {
    std::string query;
    for (const char* name : {"limit", "offset"}) {
        if (!req.has_param(name)) continue;
        const std::string v = req.get_param_value(name);
        const bool is_limit = std::string(name) == "limit";
        if (!is_count(v) || (is_limit && std::stol(v) < 1)) {
            const std::string need = is_limit ? "an integer of at least 1" : "a non-negative integer";
            std::cout << "[lessons] list refused: " << name << " is not " << need << std::endl;
            return answer(res, 400, {{"error", std::string("'") + name + "' must be " + need}});
        }
        query += (query.empty() ? "" : "&") + std::string(name) + "=" + v;
    }
    const auto r = lesson_sidecar::list(query);
    if (!r.ok()) return relay_failure(res, "the list", r);
    relay_body(res, "the list", r);
}

void remove(CoordinatorState& st, const std::string& run_id, httplib::Response& res) {
    if (run_id.size() > kMaxIdChars) {
        std::cout << "[lessons] delete refused: the run id is too long" << std::endl;
        return answer(res, 400, {{"error", "run id is too long"}});
    }
    st.lessons.bump(run_id);  // first: a write in flight for this run is not kept
    auto out = std::make_shared<lesson_sidecar::Reply>();
    const bool done = st.lessons.worker.run_and_wait([run_id, out](const std::atomic<bool>&) {
        *out = lesson_sidecar::remove(run_id);
    }, kDeleteWait);
    if (!done) {
        std::cerr << "❌ [lessons] run " << shown(run_id) << ": the delete is still queued" << std::endl;
        return answer(res, 504, {{"error", kDeleteMaybe}});
    }
    if (!out->ok()) return relay_failure(res, "the delete", *out, kDeleteMaybe);
    relay_body(res, "the delete", *out);
}

}  // namespace

void register_coordinator_routes_lessons_list(httplib::Server& svr, CoordinatorState& st) {
    svr.Get("/api/lessons", [](const httplib::Request& req, httplib::Response& res) {
        try {
            list(req, res);
        } catch (const std::exception& e) {
            std::cerr << "❌ [lessons] list: " << e.what() << std::endl;
            answer(res, 500, {{"error", "the list failed; see the coordinator log"}});
        }
    });
    svr.Delete(R"(/api/lessons/([^/]+))", [&st](const httplib::Request& req, httplib::Response& res) {
        const std::string run_id = req.matches[1];
        try {
            remove(st, run_id, res);
        } catch (const std::exception& e) {
            std::cerr << "❌ [lessons] delete " << shown(run_id) << ": " << e.what() << std::endl;
            answer(res, 500, {{"error", "the delete failed; see the coordinator log"}});
        }
    });
}
