// observer_runtime.h — Sprint 60 step 3: SUB fan-out loop.
//
// Owns one SUB socket connected to the broker XPUB backend, subscribes to the
// requested topic prefixes, and dispatches each [topic, payload] frame to every
// registered Observer in registration order.
#pragma once

#include "observer.h"

#include <atomic>
#include <memory>
#include <string>
#include <vector>

namespace matrix::observer {

struct RuntimeConfig {
    std::string host = "127.0.0.1";
    int xpub_port = 0;                       // 0 → schema default (5561)
    std::vector<std::string> subscriptions;  // empty → {"agent.", "run."}
    int poll_timeout_ms = 200;               // how often run() checks stop_
};

class ObserverRuntime {
public:
    explicit ObserverRuntime(RuntimeConfig cfg);
    ~ObserverRuntime();

    ObserverRuntime(const ObserverRuntime&) = delete;
    ObserverRuntime& operator=(const ObserverRuntime&) = delete;

    // Observers must outlive the runtime; the runtime does not own them.
    void add(Observer* obs);

    // Blocks, fanning out frames until stop() is called or the bus terminates.
    // Returns the number of frames dispatched. Never throws — bus errors are
    // logged and end the loop cleanly.
    std::uint64_t run();

    // Async-safe: unblocks run() at the next poll tick.
    void stop();

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
    std::vector<Observer*> observers_;
    std::atomic<bool> stop_{false};
};

}  // namespace matrix::observer
