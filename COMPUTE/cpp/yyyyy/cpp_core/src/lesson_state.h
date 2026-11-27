#pragma once
// The coordinator's in-memory lesson bookkeeping (CoordinatorState::lessons):
//   epoch  bumped by every clear, downvote and edit of a run, after it is saved; a
//          lesson write that started under an older epoch is not kept (Task 9 order)
//   busy   the runs whose lesson is being written: one write per run at a time
//   worker the one thread that talks to the sidecar (lesson_worker.h)
//   repairer the startup repair's retry loop (lesson_repair.h), which sleeps between
//          tries off the worker; a shutdown wakes and stops it
// `mu` guards epochs and busy only, and is never held across a call.

#include "lesson_worker.h"

#include <chrono>
#include <condition_variable>
#include <functional>
#include <iostream>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <thread>

namespace lesson_sync {

struct State {
    State() = default;
    State(const State&) = delete;
    State& operator=(const State&) = delete;
    ~State() {
        {
            std::lock_guard<std::mutex> l(stop_mu);
            stopping = true;
        }
        stop_cv.notify_all();
        if (repairer.joinable()) repairer.join();  // before the worker is destroyed
    }

    /** Sleep for `d`; false when the coordinator is stopping. */
    bool wait_or_stop(std::chrono::milliseconds d) {
        std::unique_lock<std::mutex> l(stop_mu);
        return !stop_cv.wait_for(l, d, [this] { return stopping; });
    }
    /** Run `body` on the repair thread; one at a time (a second is refused, logged). */
    void start_repair(std::function<void()> body) {
        if (repairer.joinable()) {
            std::cerr << "❌ [lessons] a repair is already running" << std::endl;
            return;
        }
        repairer = std::thread(std::move(body));
    }

    unsigned long long epoch(const std::string& run_id) {
        std::lock_guard<std::mutex> l(mu);
        const auto it = epochs.find(run_id);
        return it == epochs.end() ? 0 : it->second;
    }
    void bump(const std::string& run_id) {
        std::lock_guard<std::mutex> l(mu);
        ++epochs[run_id];
    }
    /** False when a write for this run is already running. */
    bool begin(const std::string& run_id) {
        std::lock_guard<std::mutex> l(mu);
        return busy.insert(run_id).second;
    }
    void end(const std::string& run_id) {
        std::lock_guard<std::mutex> l(mu);
        busy.erase(run_id);
    }

    std::mutex mu;
    std::map<std::string, unsigned long long> epochs;
    std::set<std::string> busy;
    std::mutex stop_mu;
    std::condition_variable stop_cv;
    bool stopping = false;
    std::thread repairer;
    Worker worker;  // last: joined before the rest is destroyed
};

}  // namespace lesson_sync
