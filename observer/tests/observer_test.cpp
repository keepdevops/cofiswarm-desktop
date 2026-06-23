// observer_test.cpp — Sprint 60 step-3 gate.
//
// 1. sse_event_for_topic() inverts the publisher mapping.
// 2. End-to-end: raw PUB → broker → ObserverRuntime fans out to SseGateway +
//    MetricsObserver. Asserts the gateway reconstructs byte-identical SSE frames
//    and the metrics counters match.
#include "observer_runtime.h"
#include "observers.h"
#include "zmq_topics.h"

#include <zmq.hpp>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

using namespace matrix::observer;
using namespace matrix::zmqbus;

namespace {
constexpr int kTestXsub = 15580;
constexpr int kTestXpub = 15581;

int g_checks = 0;
void check(bool cond, const char* what) {
    ++g_checks;
    if (!cond) { std::fprintf(stderr, "[FAIL] %s\n", what); std::exit(1); }
}

void send_frame(zmq::socket_t& s, const std::string& topic,
                const std::string& payload) {
    s.send(zmq::buffer(topic), zmq::send_flags::sndmore);
    s.send(zmq::buffer(payload), zmq::send_flags::none);
}

void test_decode() {
    check(sse_event_for_topic("agent.foreman.token") == "token", "decode token");
    check(sse_event_for_topic("agent.foreman.done") == "agent_done", "decode done");
    check(sse_event_for_topic("agent.sage.error") == "error", "decode error");
    check(sse_event_for_topic("run.run_7.final") == "final", "decode final");
}
}  // namespace

int main() {
    test_decode();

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

    // Collect reconstructed SSE frames thread-safely (runtime runs its own thread).
    std::mutex mu;
    std::vector<std::string> sse_frames;
    SseGateway gateway([&](const std::string& frame) {
        std::lock_guard<std::mutex> lk(mu);
        sse_frames.push_back(frame);
    });
    MetricsObserver metrics;

    RuntimeConfig cfg;
    cfg.xpub_port = kTestXpub;
    cfg.poll_timeout_ms = 50;
    ObserverRuntime runtime(cfg);
    runtime.add(&gateway);
    runtime.add(&metrics);
    std::thread runner([&] { runtime.run(); });

    // Let the SUB subscription propagate through the broker before publishing.
    zmq::socket_t pub{ctx, zmq::socket_type::pub};
    pub.connect(connect_xsub("127.0.0.1", kTestXsub));
    std::this_thread::sleep_for(std::chrono::milliseconds(300));

    struct F { std::string topic, payload, sse; };
    const std::vector<F> frames = {
        {agent_topic("foreman", AgentFrame::Token), R"({"agent":"foreman","delta":"hi"})",
         "event: token\ndata: {\"agent\":\"foreman\",\"delta\":\"hi\"}\n\n"},
        {agent_topic("foreman", AgentFrame::Done), R"({"agent":"foreman"})",
         "event: agent_done\ndata: {\"agent\":\"foreman\"}\n\n"},
        {agent_topic("sage", AgentFrame::Error), R"({"agent":"sage","error":"boom"})",
         "event: error\ndata: {\"agent\":\"sage\",\"error\":\"boom\"}\n\n"},
        {run_final_topic("run-9"), R"({"text":"answer"})",
         "event: final\ndata: {\"text\":\"answer\"}\n\n"},
    };
    for (const auto& f : frames) send_frame(pub, f.topic, f.payload);

    // Wait until all frames are dispatched (or time out).
    for (int i = 0; i < 60; ++i) {
        if (metrics.snapshot().frames >= frames.size()) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    runtime.stop();
    runner.join();

    {
        std::lock_guard<std::mutex> lk(mu);
        check(sse_frames.size() == frames.size(), "gateway emitted every frame");
        for (size_t i = 0; i < frames.size(); ++i)
            check(sse_frames[i] == frames[i].sse, "SSE frame byte-identical to inline writer");
    }
    const auto m = metrics.snapshot();
    check(m.frames == 4, "metrics: 4 frames");
    check(m.tokens == 1 && m.dones == 1 && m.errors == 1 && m.finals == 1,
          "metrics: 1 each token/done/error/final");

    ctx.shutdown();
    broker.join();
    std::printf("[PASS] %d checks; observers relayed + counted, SSE parity held\n",
                g_checks);
    return 0;
}
