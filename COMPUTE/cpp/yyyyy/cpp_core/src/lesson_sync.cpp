#include "lesson_sync.h"

#include "coordinator_context.h"
#include "lesson_repair.h"
#include "lesson_sidecar.h"
#include "run_outcome.h"

#include <atomic>
#include <chrono>
#include <iostream>
#include <memory>
#include <mutex>
#include <utility>

namespace lesson_sync {

namespace {

// Quoted for the log: a decoded id may hold newlines or invalid UTF-8.
std::string shown(const std::string& run_id) {
    return nlohmann::json(run_id).dump(-1, ' ', true, nlohmann::json::error_handler_t::replace);
}

struct Credit {
    bool found = false;
    nlohmann::json verdict;  // the stored one, or null
    std::vector<std::string> lessons;
};

// Read under the history lock, released before any call.
Credit credit_of(CoordinatorState& st, const std::string& run_id) {
    Credit c;
    std::lock_guard<std::mutex> lock(st.history_mutex);
    for (const auto& e : st.history) {
        if (!e.is_object() || e.value("_run_id", nlohmann::json()) != run_id) continue;
        c.found = true;
        c.verdict = run_outcome::verdict_of(e);
        c.lessons = used_lessons(e);
        break;
    }
    return c;
}

// Send the run's current credit; ok when there is none to send.
lesson_sidecar::Reply send_credit(CoordinatorState& st, const std::string& run_id) {
    const Credit c = credit_of(st, run_id);
    if (!c.found || c.lessons.empty()) {
        lesson_sidecar::Reply none;
        none.status = 200;
        return none;
    }
    return lesson_sidecar::votes(run_id, c.lessons, c.verdict);
}

}  // namespace

std::vector<std::string> used_lessons(const nlohmann::json& entry) {
    std::vector<std::string> out;
    if (!entry.is_object() || !entry.contains("_meta") || !entry["_meta"].is_object()) return out;
    const auto& meta = entry["_meta"];
    if (!meta.contains("lessons") || !meta["lessons"].is_array()) return out;
    for (const auto& id : meta["lessons"])
        if (id.is_string() && !id.get_ref<const std::string&>().empty()) out.push_back(id.get<std::string>());
    return out;
}

void after_vote(CoordinatorState& st, const std::string& run_id, const nlohmann::json& verdict) {
    const bool drop = verdict != "up";
    if (drop) st.lessons.bump(run_id);
    st.lessons.worker.post([&st, run_id, drop] {
        std::string failed;
        if (drop) {
            const auto r = lesson_sidecar::remove(run_id);
            if (!r.ok()) failed = r.error;
        }
        if (const auto r = send_credit(st, run_id); !r.ok())
            failed += (failed.empty() ? "" : "; ") + r.error;
        if (!failed.empty())
            std::cerr << "❌ [lessons] run " << shown(run_id) << ": the sidecar was not updated ("
                      << failed << "); the vote is saved" << std::endl;
    });
}

void after_edit(CoordinatorState& st, const std::string& run_id) {
    st.lessons.bump(run_id);
    st.lessons.worker.post([run_id] {
        const auto r = lesson_sidecar::remove(run_id);
        if (!r.ok())
            std::cerr << "❌ [lessons] run " << shown(run_id) << ": its lesson was not deleted after an edit ("
                      << r.error << "); the edit is saved" << std::endl;
    });
}

namespace {

// One try on the worker: what was not sent, from the first run the sidecar did not
// answer for (the rest would wait out the same timeout), plus those it refused.
lesson_repair::Attempt try_send(CoordinatorState& st, const std::vector<std::string>& runs) {
    auto out = std::make_shared<lesson_repair::Attempt>();
    const auto wait = std::chrono::milliseconds((runs.size() + 1) * 2 * lesson_sidecar::kTimeoutMs);
    const bool done = st.lessons.worker.run_and_wait([&st, runs, out](const std::atomic<bool>& cancelled) {
        for (size_t i = 0; i < runs.size(); ++i) {
            if (cancelled) {
                out->left.insert(out->left.end(), runs.begin() + i, runs.end());
                return;
            }
            const auto r = send_credit(st, runs[i]);  // read now: a newer vote wins
            if (r.ok()) continue;
            if (out->why.empty()) out->why = shown(runs[i]) + ": " + r.error;
            if (r.status == 0) {
                out->left.insert(out->left.end(), runs.begin() + i, runs.end());
                return;
            }
            out->left.push_back(runs[i]);
        }
    }, wait);
    if (!done) {
        std::cerr << "❌ [lessons] repair: a try did not finish in " << wait.count() / 1000 << " s" << std::endl;
        return {runs, "the try did not finish in time"};
    }
    return *out;
}

}  // namespace

size_t repair(CoordinatorState& st) {
    std::vector<std::string> runs;
    {
        std::lock_guard<std::mutex> lock(st.history_mutex);
        for (const auto& e : st.history) {
            if (!e.is_object() || !e.contains("_run_id") || !e["_run_id"].is_string()) continue;
            if (used_lessons(e).empty() || run_outcome::verdict_of(e).is_null()) continue;
            runs.push_back(e["_run_id"].get<std::string>());
        }
    }
    if (runs.empty()) return 0;
    std::cout << "[lessons] re-sending the votes of " << runs.size() << " run(s) that used lessons" << std::endl;
    const size_t n = runs.size();
    st.lessons.start_repair([&st, runs = std::move(runs)] {
        try {
            lesson_repair::run(
                runs, [&st](const std::vector<std::string>& p) { return try_send(st, p); },
                [&st](std::chrono::milliseconds d) { return st.lessons.wait_or_stop(d); });
        } catch (const std::exception& e) {
            std::cerr << "❌ [lessons] repair failed: " << e.what() << std::endl;
        }
    });
    return n;
}

}  // namespace lesson_sync
