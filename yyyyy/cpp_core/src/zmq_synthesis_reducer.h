// zmq_synthesis_reducer.h — Sprint 60 step 4: bus-driven synthesis barrier.
//
// Replaces the threads.join() barrier in stream_parallel_agents
// (coordinator_routes_architect_stream_modes.cpp:87) as the gate that releases
// the cascade synthesizer. Instead of joining producer threads, the reducer SUBs
// the bus and counts one `agent.<name>.done` frame per participant. Because each
// producer commits outputs[name] under the shared mutex BEFORE publishing its
// done frame, "all dones seen" implies "all outputs committed" — the same
// guarantee join() gave, but decoupled from the producer threads.
//
// In-process today we still keep a residual cleanup join (the threads own
// stack-captured references); once agents become separate worker processes the
// join disappears and the reducer is the sole barrier.
#pragma once

#include <chrono>
#include <cstddef>
#include <memory>
#include <string>
#include <vector>

namespace matrix::zmqbus {

class SynthesisReducer {
public:
    // Subscribes (exactly) to each done topic and lets the subscription settle
    // before returning, so frames published right after aren't missed. Returns
    // nullptr (and logs) if the bus is unreachable. done_topics: one
    // agent_topic(name, Done) per participant.
    static std::unique_ptr<SynthesisReducer> create(
        const std::vector<std::string>& done_topics);
    ~SynthesisReducer();

    SynthesisReducer(const SynthesisReducer&) = delete;
    SynthesisReducer& operator=(const SynthesisReducer&) = delete;

    // Blocks until `expected` distinct done frames have arrived or `timeout`
    // elapses. Returns the count of distinct dones seen (== expected on success,
    // < expected if a straggler's done never reached the bus). Never throws.
    std::size_t wait(std::size_t expected, std::chrono::milliseconds timeout);

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
    explicit SynthesisReducer(std::unique_ptr<Impl> impl);
};

}  // namespace matrix::zmqbus
