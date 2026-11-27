#include "lesson_sidecar.h"

#include "httplib.h"
#include "stack_ports.h"

#include <algorithm>
#include <chrono>
#include <exception>

namespace lesson_sidecar {

namespace {

Reply send(const char* method, const std::string& path, const nlohmann::json* body) {
    Reply r;
    try {
        const auto budget = std::chrono::milliseconds(kTimeoutMs);
        httplib::Client cli("127.0.0.1", stack_ports::rag());
        cli.set_connection_timeout(budget);
        cli.set_read_timeout(budget);
        cli.set_write_timeout(budget);
        cli.set_max_timeout(budget);
        const std::string text = body ? body->dump(-1, ' ', false, nlohmann::json::error_handler_t::replace) : "";
        httplib::Result res;
        const std::string m = method;
        if (m == "GET") res = cli.Get(path);
        else if (m == "POST") res = cli.Post(path, text, "application/json");
        else if (m == "PUT") res = cli.Put(path, text, "application/json");
        else res = cli.Delete(path);
        if (!res) {
            r.error = std::string(method) + " " + path + ": " + httplib::to_string(res.error());
            // httplib reports a read timeout awaiting the response line as Error::Read (httplib.h,
            // "if (write_request_success) error = Error::Read"), the same as a reset, so Read is
            // taken as "no answer in time"; only ConnectionClosed is told apart.
            const auto e = res.error();
            r.timed_out = e == httplib::Error::ConnectionTimeout || e == httplib::Error::Timeout
                || e == httplib::Error::Read;
            return r;
        }
        r.status = res->status;
        r.body = res->body;
        if (res->status != 200) r.error = std::string(method) + " " + path + ": HTTP " + std::to_string(res->status);
    } catch (const std::exception& e) {
        r.error = std::string(method) + " " + path + ": " + e.what();
    }
    return r;
}

}  // namespace

Reply add(const nlohmann::json& lesson) {
    return send("POST", "/lessons", &lesson);
}

Reply remove(const std::string& run_id) {
    return send("DELETE", "/lessons/" + httplib::encode_path_component(run_id), nullptr);
}

Reply list(const std::string& query) {
    return send("GET", query.empty() ? "/lessons" : "/lessons?" + query, nullptr);
}

Reply votes(const std::string& voter_run_id, const std::vector<std::string>& lesson_run_ids,
            const nlohmann::json& verdict) {
    for (size_t i = 0; i < lesson_run_ids.size(); i += kMaxVoteIds) {
        const size_t end = std::min(lesson_run_ids.size(), i + kMaxVoteIds);
        const nlohmann::json body = {
            {"voter_run_id", voter_run_id},
            {"lesson_run_ids", std::vector<std::string>(lesson_run_ids.begin() + i, lesson_run_ids.begin() + end)},
            {"verdict", verdict}};
        Reply r = send("PUT", "/lessons/votes", &body);
        if (!r.ok()) return r;
    }
    Reply ok;
    ok.status = 200;
    return ok;
}

}  // namespace lesson_sidecar
