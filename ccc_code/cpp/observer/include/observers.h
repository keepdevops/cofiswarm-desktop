// observers.h — Sprint 60 step 3: the three concrete observers.
//
//   SseGateway     — reconstructs byte-identical SSE frames and relays them out
//   MetricsObserver — counts token/done/error/final frames + bytes
//   LoggerObserver  — one structured log line per frame
//
// Each is small and side-effect-only, so they live header-only here rather than
// as three near-empty translation units.
#pragma once

#include "observer.h"
#include "zmq_topics.h"

#include <atomic>
#include <cstdint>
#include <functional>
#include <iostream>
#include <string>
#include <utility>

namespace matrix::observer {

// ── SseGateway ────────────────────────────────────────────────────────────────
// Inverts the publisher: maps a bus frame back to the exact SSE wire bytes the
// coordinator's inline writer would have produced —
//     "event: <event>\ndata: <data_json>\n\n"
// (see coordinator_routes_architect_stream.cpp). The reconstructed frame is
// handed to a sink (e.g. an httplib DataSink relay). This is the parity seam for
// step 5; the framing here MUST match the inline writer byte-for-byte.
class SseGateway : public Observer {
public:
    using FrameSink = std::function<void(const std::string& sse_frame)>;

    explicit SseGateway(FrameSink sink) : sink_(std::move(sink)) {}

    void on_frame(const std::string& topic, const std::string& payload) override {
        const std::string event = zmqbus::sse_event_for_topic(topic);
        std::string frame = "event: " + event + "\ndata: " + payload + "\n\n";
        if (sink_) sink_(frame);
    }

    const char* name() const override { return "sse-gateway"; }

private:
    FrameSink sink_;
};

// ── MetricsObserver ───────────────────────────────────────────────────────────
// Cheap counters off the bus. Atomic so a future reader thread (e.g. /metrics)
// can sample without locking the runtime.
class MetricsObserver : public Observer {
public:
    struct Snapshot {
        std::uint64_t tokens, dones, errors, finals, frames, payload_bytes;
    };

    void on_frame(const std::string& topic, const std::string& payload) override {
        frames_.fetch_add(1, std::memory_order_relaxed);
        payload_bytes_.fetch_add(payload.size(), std::memory_order_relaxed);
        const std::string event = zmqbus::sse_event_for_topic(topic);
        if (event == "token")           tokens_.fetch_add(1, std::memory_order_relaxed);
        else if (event == "agent_done") dones_.fetch_add(1, std::memory_order_relaxed);
        else if (event == "error")      errors_.fetch_add(1, std::memory_order_relaxed);
        else if (event == "final")      finals_.fetch_add(1, std::memory_order_relaxed);
    }

    const char* name() const override { return "metrics"; }

    Snapshot snapshot() const {
        return {tokens_.load(), dones_.load(), errors_.load(), finals_.load(),
                frames_.load(), payload_bytes_.load()};
    }

private:
    std::atomic<std::uint64_t> tokens_{0}, dones_{0}, errors_{0}, finals_{0},
                               frames_{0}, payload_bytes_{0};
};

// ── LoggerObserver ────────────────────────────────────────────────────────────
// Structured one-line-per-frame log. Defaults to std::clog; injectable for tests.
class LoggerObserver : public Observer {
public:
    explicit LoggerObserver(std::ostream& os = std::clog) : os_(os) {}

    void on_frame(const std::string& topic, const std::string& payload) override {
        os_ << "[obs] " << topic << "  (" << payload.size() << "B) "
            << preview(payload) << "\n";
    }

    const char* name() const override { return "logger"; }

private:
    // Single-line, length-capped preview so a multi-KB final answer or a token
    // with newlines can't wreck the log.
    static std::string preview(const std::string& s) {
        constexpr size_t kMax = 80;
        std::string out = s.substr(0, kMax);
        for (char& c : out) if (c == '\n' || c == '\r') c = ' ';
        if (s.size() > kMax) out += "…";
        return out;
    }

    std::ostream& os_;
};

}  // namespace matrix::observer
