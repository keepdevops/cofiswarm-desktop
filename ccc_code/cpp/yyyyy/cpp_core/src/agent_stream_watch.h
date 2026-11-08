#pragma once
// Ends an engine request when its cancel flag is set, even while the request is
// blocked waiting for the first byte. A stream's receiver only runs when data
// arrives, and llama-server sends nothing while it reads a prompt, so a cancel
// used to wait out the whole prompt. Closing the socket also tells the engine to
// drop the request, which frees its slot for the agents still waiting.

#include "httplib.h"

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <iostream>
#include <mutex>
#include <thread>

namespace agent_stream {

class CancelWatch {
public:
    CancelWatch(httplib::Client& cli, std::atomic<bool>* cancel)
        : cli_(cli), cancel_(cancel), thread_([this] { watch(); }) {}

    ~CancelWatch() {
        {
            std::lock_guard<std::mutex> lk(mu_);
            finished_ = true;
        }
        cv_.notify_all();
        thread_.join();
    }

    CancelWatch(const CancelWatch&) = delete;
    CancelWatch& operator=(const CancelWatch&) = delete;

private:
    void watch() {
        if (!cancel_) return;
        std::unique_lock<std::mutex> lk(mu_);
        while (!finished_) {
            if (cancel_->load()) {
                std::cerr << "[agent_stream] cancel: closing the engine connection" << std::endl;
                cli_.stop();
                return;
            }
            cv_.wait_for(lk, std::chrono::milliseconds(100));
        }
    }

    httplib::Client& cli_;
    std::atomic<bool>* cancel_;
    std::mutex mu_;
    std::condition_variable cv_;
    bool finished_ = false;
    std::thread thread_;  // last: starts after every member it reads exists
};

} // namespace agent_stream
