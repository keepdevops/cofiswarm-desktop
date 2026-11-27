#pragma once
// One thread for every call to the sidecar about lessons, run in the order asked.
// A delete queued by a clear can then never overtake, or be overtaken by, the lesson
// write it cancels, and a vote's credit is sent in vote order. Callers hold no lock
// while a job runs; jobs take st.history_mutex only to read, never across a call.
//
// post() never blocks on the sidecar: a vote or an edit queues its job and answers.
// run_and_wait() is for the lesson route, which answers with the result; when its
// wait runs out the job is told it is cancelled (it may not have started).

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <exception>
#include <functional>
#include <iostream>
#include <memory>
#include <mutex>
#include <thread>

namespace lesson_sync {

class Worker {
public:
    Worker() = default;
    Worker(const Worker&) = delete;
    Worker& operator=(const Worker&) = delete;

    ~Worker() {
        size_t dropped = 0;
        {
            std::lock_guard<std::mutex> l(mu_);
            stop_ = true;
            dropped = jobs_.size();
            jobs_.clear();
        }
        cv_.notify_all();
        if (thread_.joinable()) thread_.join();
        if (dropped) std::cerr << "❌ [lessons] " << dropped << " sidecar job(s) dropped at exit" << std::endl;
    }

    void post(std::function<void()> job) {
        {
            std::lock_guard<std::mutex> l(mu_);
            if (stop_) {
                std::cerr << "❌ [lessons] sidecar job refused: shutting down" << std::endl;
                return;
            }
            jobs_.push_back(std::move(job));
            if (!thread_.joinable()) thread_ = std::thread([this] { loop(); });
        }
        cv_.notify_one();
    }

    /** Run `job` on the worker; true when it finished within `wait`. */
    bool run_and_wait(std::function<void(const std::atomic<bool>& cancelled)> job,
                      std::chrono::milliseconds wait) {
        struct Shared {
            std::mutex mu;
            std::condition_variable cv;
            bool done = false;
            std::atomic<bool> cancelled{false};
        };
        auto s = std::make_shared<Shared>();
        post([s, job = std::move(job)] {
            try {
                job(s->cancelled);
            } catch (const std::exception& e) {
                std::cerr << "❌ [lessons] sidecar job threw: " << e.what() << std::endl;
            }
            std::lock_guard<std::mutex> l(s->mu);
            s->done = true;
            s->cv.notify_all();
        });
        std::unique_lock<std::mutex> l(s->mu);
        if (s->cv.wait_for(l, wait, [&] { return s->done; })) return true;
        s->cancelled = true;
        return false;
    }

private:
    void loop() {
        for (;;) {
            std::function<void()> job;
            {
                std::unique_lock<std::mutex> l(mu_);
                cv_.wait(l, [this] { return stop_ || !jobs_.empty(); });
                if (stop_) return;
                job = std::move(jobs_.front());
                jobs_.pop_front();
            }
            try {
                job();
            } catch (const std::exception& e) {
                std::cerr << "❌ [lessons] sidecar job threw: " << e.what() << std::endl;
            } catch (...) {
                std::cerr << "❌ [lessons] sidecar job threw" << std::endl;
            }
        }
    }

    std::mutex mu_;
    std::condition_variable cv_;
    std::deque<std::function<void()>> jobs_;
    bool stop_ = false;
    std::thread thread_;
};

}  // namespace lesson_sync
