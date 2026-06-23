// zmq_event_publisher.h — Sprint 60 step 2: publisher seam.
//
// Re-targets the coordinator's `write_event(event, data_json)` callback onto the
// ZeroMQ Subject→Observer bus WITHOUT changing any caller. `stream_parallel_
// agents` and the synthesizer keep calling the same `WriteEventFn`; we only swap
// what that function does at the construction site (coordinator_routes_architect
// _stream.cpp) via tee_to_bus().
//
// Seam vocabulary (unchanged, see coordinator_routes_architect_stream_modes.cpp):
//   write_event("token",      {"agent": <name>, "delta": <text>})
//   write_event("agent_done", {"agent": <name>})
//   write_event("error",      {"agent": <name>, "error": <msg>})
// plus synthesizer events carrying no "agent" → mapped to run.<id>.<event>.
#pragma once

#include <functional>
#include <memory>
#include <string>

namespace matrix::zmqbus {

// Same shape as WriteEventFn (coordinator_routes_architect_synthesis.h). Kept as
// a local alias so this module is testable without the coordinator headers.
using EventSink = std::function<void(const std::string&, const std::string&)>;

// Owns a PUB socket connected to the broker XSUB frontend and maps seam calls to
// bus frames. Created via create(); null on failure (caller falls back to SSE).
class EventPublisher {
public:
    // run_id labels run.<id>.final frames. Returns nullptr (and logs) if the bus
    // is unreachable. Endpoint: MATRIX_ZMQ_HOST / MATRIX_ZMQ_XSUB.
    static std::unique_ptr<EventPublisher> create(const std::string& run_id);
    ~EventPublisher();

    EventPublisher(const EventPublisher&) = delete;
    EventPublisher& operator=(const EventPublisher&) = delete;

    // Maps (event, data_json) → [topic, data_json] and PUBs it. Never throws:
    // a publish failure is logged, not propagated (the SSE path is the source of
    // truth until parity is signed off).
    void publish(const std::string& event, const std::string& data_json);

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
    explicit EventPublisher(std::unique_ptr<Impl> impl);
};

// If MATRIX_ZMQ_BUS=1, returns a sink that first calls `base` (the SSE writer)
// and then publishes to the bus, keeping the publisher alive for the sink's
// lifetime. Otherwise (flag off or bus unreachable) returns `base` unchanged.
EventSink tee_to_bus(EventSink base, const std::string& run_id);

}  // namespace matrix::zmqbus
