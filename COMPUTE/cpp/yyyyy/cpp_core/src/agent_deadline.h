#pragma once
// One agent's wall-clock budget in a parallel fan-out, enforced by its own timer.
// It used to be checked only when a token arrived, so an agent whose engine was
// still reading a long prompt could wait many minutes and was then cut after its
// first word. The timer also carries a run-wide stop to an agent that has
// produced nothing yet.

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <thread>

namespace agent_deadline {

// One agent's wall-clock budget in a parallel fan-out, in seconds (0 = none).
// `cap` is the run-wide cap (MATRIX_CASCADE_AGENT_DEADLINE_SECS; 0 turns budgets
// off). An agent whose read_timeout_secs was raised above the default was sized
// for slow work, such as a reasoning model thinking for minutes, so it gets its
// own timeout instead of being cut at the shared cap. Untuned agents keep the
// cap, which is what stops a runaway proposer holding the synthesis barrier.
inline int budget_secs(int cap, int read_timeout_secs, int default_read_timeout_secs) {
    if (cap <= 0) return 0;
    return read_timeout_secs > default_read_timeout_secs ? std::max(cap, read_timeout_secs) : cap;
}

class Timer {
public:
    Timer(std::atomic<bool>& agent_cancel, std::atomic<bool>* run_cancel,
          std::chrono::steady_clock::time_point deadline, bool deadline_on)
        : agent_cancel_(agent_cancel), run_cancel_(run_cancel),
          deadline_(deadline), deadline_on_(deadline_on),
          thread_([this] { watch(); }) {}

    ~Timer() {
        {
            std::lock_guard<std::mutex> lk(mu_);
            finished_ = true;
        }
        cv_.notify_all();
        thread_.join();
    }

    Timer(const Timer&) = delete;
    Timer& operator=(const Timer&) = delete;

    bool timed_out() const { return timed_out_.load(); }

private:
    void watch() {
        std::unique_lock<std::mutex> lk(mu_);
        while (!finished_) {
            if (run_cancel_ && run_cancel_->load()) { agent_cancel_.store(true); return; }
            if (deadline_on_ && std::chrono::steady_clock::now() >= deadline_) {
                timed_out_.store(true);
                agent_cancel_.store(true);
                return;
            }
            cv_.wait_for(lk, std::chrono::milliseconds(100));
        }
    }

    std::atomic<bool>& agent_cancel_;
    std::atomic<bool>* run_cancel_;
    const std::chrono::steady_clock::time_point deadline_;
    const bool deadline_on_;
    std::atomic<bool> timed_out_{false};
    std::mutex mu_;
    std::condition_variable cv_;
    bool finished_ = false;
    std::thread thread_;  // last: starts after every member it reads exists
};

} // namespace agent_deadline
