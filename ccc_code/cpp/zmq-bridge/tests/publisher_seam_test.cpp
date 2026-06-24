// publisher_seam_test.cpp — Sprint 60 step-2 gate.
//
// Drives the coordinator's publisher seam (zmq_event_publisher) with the exact
// (event, data_json) calls that coordinator_routes_architect_stream_modes.cpp
// emits, and asserts that:
//   1. tee_to_bus() still forwards every call to the SSE base sink (parity), and
//   2. each call lands on the bus with the correct topic + byte-identical payload.
//
// Self-contained broker on test-only ports; publisher points at it via env.
#include "zmq_event_publisher.h"
#include "zmq_topics.h"

#include <zmq.hpp>

#include <cassert>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <thread>
#include <utility>
#include <vector>

using namespace matrix::zmqbus;

namespace {
constexpr int kTestXsub = 15570;
constexpr int kTestXpub = 15571;

int g_checks = 0;
void check(bool cond, const char* what) {
    ++g_checks;
    if (!cond) { std::fprintf(stderr, "[FAIL] %s\n", what); std::exit(1); }
}

std::pair<std::string, std::string> recv_frame(zmq::socket_t& s) {
    zmq::message_t f0, f1;
    auto r0 = s.recv(f0);
    check(r0.has_value(), "recv topic (no timeout)");
    check(s.get(zmq::sockopt::rcvmore), "topic has payload frame");
    auto r1 = s.recv(f1);
    check(r1.has_value(), "recv payload");
    return {f0.to_string(), f1.to_string()};
}
}  // namespace

int main() {
    const std::string run_id = "run 7";  // space → sanitized to run_7

    setenv("MATRIX_ZMQ_BUS", "1", 1);
    setenv("MATRIX_ZMQ_HOST", "127.0.0.1", 1);
    setenv("MATRIX_ZMQ_XSUB", std::to_string(kTestXsub).c_str(), 1);
    setenv("MATRIX_ZMQ_CONNECT_SETTLE_MS", "300", 1);

    zmq::context_t ctx{1};
    std::thread broker([&ctx] {
        try {
            zmq::socket_t fe{ctx, zmq::socket_type::xsub};
            zmq::socket_t be{ctx, zmq::socket_type::xpub};
            be.set(zmq::sockopt::xpub_verbose, 1);
            fe.bind(bind_xsub(kTestXsub));
            be.bind(bind_xpub(kTestXpub));
            zmq::proxy(fe, be);
        } catch (const zmq::error_t& e) {
            if (e.num() != ETERM) std::fprintf(stderr, "[broker] %s\n", e.what());
        }
    });

    zmq::socket_t sub{ctx, zmq::socket_type::sub};
    sub.connect(connect_xpub("127.0.0.1", kTestXpub));
    sub.set(zmq::sockopt::subscribe, "");      // everything
    sub.set(zmq::sockopt::rcvtimeo, 3000);

    // SSE base sink: records every call so we can prove the tee preserves parity.
    std::vector<std::pair<std::string, std::string>> base_calls;
    EventSink base = [&](const std::string& ev, const std::string& data) {
        base_calls.emplace_back(ev, data);
    };

    EventSink sink = tee_to_bus(std::move(base), run_id);
    check(static_cast<bool>(sink), "tee produced a sink");

    // The exact frames the modes file emits, plus a run-level synth event.
    struct Frame { const char* event; std::string data; std::string topic; };
    const std::vector<Frame> frames = {
        {"token",      R"({"agent":"foreman","delta":"hi"})",  "agent.foreman.token"},
        {"agent_done", R"({"agent":"foreman"})",               "agent.foreman.done"},
        {"error",      R"({"agent":"sage","error":"boom"})",   "agent.sage.error"},
        {"final",      R"({"text":"answer"})",                 "run.run_7.final"},
    };

    for (const auto& f : frames) sink(f.event, f.data);

    for (const auto& f : frames) {
        auto [topic, payload] = recv_frame(sub);
        check(topic == f.topic, ("topic == " + f.topic).c_str());
        check(payload == f.data, "payload byte-identical to seam data");
    }

    // Parity: the SSE base sink saw every call, in order, unchanged.
    check(base_calls.size() == frames.size(), "base sink got every call");
    for (size_t i = 0; i < frames.size(); ++i) {
        check(base_calls[i].first == frames[i].event, "base event matches");
        check(base_calls[i].second == frames[i].data, "base data matches");
    }

    ctx.shutdown();
    broker.join();
    std::printf("[PASS] %d checks; seam frames mapped to bus topics + SSE parity held\n",
                g_checks);
    return 0;
}
