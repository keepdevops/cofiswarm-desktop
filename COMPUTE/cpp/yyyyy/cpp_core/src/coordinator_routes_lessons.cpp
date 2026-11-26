#include "coordinator_routes_lessons.h"

#include "agent_client.h"
#include "agent_health.h"
#include "coordinator_context.h"
#include "lesson_eligible.h"
#include "lesson_prompt.h"
#include "lesson_sidecar.h"
#include "recall_cap.h"

#include <atomic>
#include <chrono>
#include <iostream>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace {

using nlohmann::json;

// The worker may be busy with other runs' credit first, each call within 5 s.
constexpr std::chrono::milliseconds kWriteWait{30000};

constexpr const char* kBusy = "a lesson for this run is already being written";
constexpr const char* kChanged = "the run changed while its lesson was written; no lesson was kept";

std::string shown(const std::string& run_id) {
    return json(run_id).dump(-1, ' ', true, json::error_handler_t::replace);
}

// What the write was based on, to tell whether the run changed since.
struct Snapshot {
    unsigned long long epoch = 0;
    std::string prompt, answer, mode, session;
    json outcome, entry;
};

lesson_eligible::Found look(CoordinatorState& st, const std::string& run_id, Snapshot& s) {
    std::lock_guard<std::mutex> lock(st.history_mutex);
    lesson_eligible::Found f = lesson_eligible::check(st.history, run_id);
    if (f.status != 200) return f;
    const json& e = st.history[f.index];
    s.prompt = e["prompt"].get<std::string>();
    s.answer = f.answer;
    s.mode = e.contains("_mode") && e["_mode"].is_string() ? e["_mode"].get<std::string>() : "";
    s.session = e.contains("_session_id") && e["_session_id"].is_string() ? e["_session_id"].get<std::string>() : "";
    s.outcome = e[run_outcome::kKey];
    s.entry = e;
    return f;
}

bool unchanged(CoordinatorState& st, const std::string& run_id, const Snapshot& before) {
    Snapshot now;
    now.epoch = st.lessons.epoch(run_id);
    return look(st, run_id, now).status == 200 && now.epoch == before.epoch
        && now.answer == before.answer && now.outcome == before.outcome;
}

// D4, read from the roster, the startup config and the run's mode. A copy: the
// call is made with no lock held.
std::optional<Agent> writer_for(CoordinatorState& st, const Snapshot& s) {
    std::string configured, synthesizer;
    json mode_cfg = json::object();
    const json coord = st.startup_config.is_object() ? st.startup_config.value("coordinator", json::object())
                                                     : json::object();
    if (coord.is_object() && coord.contains("lessons") && coord["lessons"].is_object()
        && coord["lessons"].contains("agent") && coord["lessons"]["agent"].is_string())
        configured = coord["lessons"]["agent"].get<std::string>();
    {
        std::lock_guard<std::mutex> lock(st.modes_config_mutex);
        if (!s.mode.empty() && st.modes_config.contains(s.mode) && st.modes_config[s.mode].is_object()) {
            const json& mc = st.modes_config[s.mode];
            mode_cfg = mc;
            if (mc.contains("synthesizer") && mc["synthesizer"].is_string())
                synthesizer = mc["synthesizer"].get<std::string>();
        }
    }
    std::vector<std::string> roster, answering;
    for (const auto& a : st.agents) roster.push_back(a.name);
    for (const Agent* a : recall_cap::recipients(st.agents, s.mode, mode_cfg, {})) answering.push_back(a->name);
    const auto w = lesson_eligible::pick_writer(configured, synthesizer, s.entry, roster, answering,
                                                [](const std::string& n) { return !agent_health::is_open(n); });
    for (const auto& a : st.agents)
        if (a.name == w.name) {
            std::cout << "[lessons] writer " << a.name << " (" << w.why << ")" << std::endl;
            return a;
        }
    return std::nullopt;
}

struct Busy {
    CoordinatorState& st;
    std::string run_id;
    ~Busy() { st.lessons.end(run_id); }
};

enum class Write { Cancelled, Changed, Written, Failed };

void delete_and_wait(CoordinatorState& st, const std::string& run_id) {
    const bool done = st.lessons.worker.run_and_wait([run_id](const std::atomic<bool>&) {
        const auto r = lesson_sidecar::remove(run_id);
        if (!r.ok())
            std::cerr << "❌ [lessons] run " << shown(run_id) << ": its lesson was not deleted (" << r.error
                      << ")" << std::endl;
    }, kWriteWait);
    if (!done) std::cerr << "❌ [lessons] run " << shown(run_id) << ": the delete is still queued" << std::endl;
}

void handle(CoordinatorState& st, const std::string& run_id, httplib::Response& res) {
    auto answer = [&res](int status, const json& body) {
        res.status = status;
        res.set_content(body.dump(-1, ' ', false, json::error_handler_t::replace), "application/json");
    };
    auto fail = [&](int status, const std::string& why) { answer(status, {{"error", why}}); };

    Snapshot s;
    s.epoch = st.lessons.epoch(run_id);  // before the read, so a later change is always seen
    const auto found = look(st, run_id, s);
    if (found.status == 404) {
        std::cout << "[lessons] unknown run_id " << shown(run_id) << std::endl;
        return fail(404, found.reason);
    }
    if (found.status != 200) {
        std::cout << "[lessons] " << shown(run_id) << " refused: " << found.reason << std::endl;
        return fail(409, found.reason);
    }
    if (!st.lessons.begin(run_id)) {
        std::cout << "[lessons] " << shown(run_id) << " refused: " << kBusy << std::endl;
        return fail(409, kBusy);
    }
    Busy busy{st, run_id};

    const auto writer = writer_for(st, s);
    if (!writer) {
        std::cerr << "❌ [lessons] " << shown(run_id) << ": no live agent can write the lesson" << std::endl;
        return fail(503, "no live agent can write the lesson (set coordinator.lessons.agent, or start an agent)");
    }
    // The roster role fights the lesson instruction. This call uses the instruction
    // alone: description is what call_agent prepends as "# Role".
    Agent neutral = *writer;
    neutral.description.clear();
    const std::string reply = call_agent_with_system(
        neutral, lesson_prompt::kInstruction, lesson_prompt::build(s.prompt, s.answer));
    if (lesson_eligible::engine_failure(reply, writer->name)) {
        std::cerr << "❌ [lessons] " << shown(run_id) << ": the writer " << writer->name << " failed" << std::endl;
        return fail(502, "the lesson writer " + writer->name + " failed");
    }
    const auto lesson = lesson_prompt::clean(reply);
    if (!lesson) {
        std::cout << "[lessons] " << shown(run_id) << ": " << writer->name << " found nothing reusable" << std::endl;
        return answer(200, {{"lesson", nullptr}, {"agent", writer->name}});
    }

    const json body = {{"run_id", run_id}, {"session_id", s.session}, {"mode", s.mode.empty() ? "unknown" : s.mode},
                       {"prompt", s.prompt}, {"lesson", *lesson}};
    struct Outcome {
        Write what = Write::Cancelled;
        int status = 0;  // 0: the store gave no HTTP answer, so the write may still land
        std::string error;
    };
    auto out = std::make_shared<Outcome>();
    const bool done = st.lessons.worker.run_and_wait([&st, run_id, s, body, out](const std::atomic<bool>& cancelled) {
        if (cancelled) return;                      // the route has answered
        if (!unchanged(st, run_id, s)) {
            out->what = Write::Changed;
            return;
        }
        const auto r = lesson_sidecar::add(body);
        out->what = r.ok() ? Write::Written : Write::Failed;
        out->status = r.status;
        out->error = r.error;
    }, kWriteWait);
    auto maybe = [&]() {
        std::cerr << "❌ [lessons] " << shown(run_id)
                  << ": the lessons store did not answer; the lesson may still be saved" << std::endl;
        return fail(504, "the lesson may still be saved");
    };
    if (!done) {
        st.lessons.worker.post([run_id] {  // in case it lands late
            const auto r = lesson_sidecar::remove(run_id);
            if (!r.ok())
                std::cerr << "❌ [lessons] run " << shown(run_id) << ": the cleanup delete after a timed-out"
                          << " write failed (" << r.error << "); a late lesson may stay" << std::endl;
        });
        return maybe();
    }
    if (out->what == Write::Failed) {
        if (out->status == 0) return maybe();  // timed out after the body was sent
        std::cerr << "❌ [lessons] " << shown(run_id) << ": not saved (" << out->error << ")" << std::endl;
        return fail(502, "the lessons store did not take the lesson");
    }
    if (out->what != Write::Written || !unchanged(st, run_id, s)) {
        if (out->what == Write::Written) delete_and_wait(st, run_id);
        std::cout << "[lessons] " << shown(run_id) << " refused: " << kChanged << std::endl;
        return fail(409, kChanged);
    }
    std::cout << "[lessons] " << shown(run_id) << " saved (" << lesson->size() << " bytes, by "
              << writer->name << ")" << std::endl;
    answer(200, {{"lesson", *lesson}, {"agent", writer->name}});
}

}  // namespace

void register_coordinator_routes_lessons(httplib::Server& svr, CoordinatorState& st) {
    svr.Post(R"(/api/lessons/([^/]+))", [&st](const httplib::Request& req, httplib::Response& res) {
        const std::string run_id = req.matches[1];
        try {
            handle(st, run_id, res);
        } catch (const std::exception& e) {
            std::cerr << "❌ [lessons] " << shown(run_id) << ": " << e.what() << std::endl;
            res.status = 500;
            res.set_content(json{{"error", "lesson failed; see the coordinator log"}}.dump(), "application/json");
        }
    });
}
