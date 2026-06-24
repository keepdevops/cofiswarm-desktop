// zmq_topics_test.cpp — Sprint 60 step-1 gate.
//
// 1. Topic-schema invariants (builders + sanitize).
// 2. A single token frame round-trips worker(PUB)→broker(XSUB/XPUB)→observer(SUB).
//
// Self-contained: the broker runs in a background thread on test-only ports so
// it never collides with a live broker on 5560/5561.
#include "zmq_topics.h"

#include <zmq.hpp>

#include <cassert>
#include <chrono>
#include <cstdio>
#include <string>
#include <thread>

using namespace matrix::zmqbus;

namespace {
constexpr int kTestXsub = 15560;
constexpr int kTestXpub = 15561;

int g_checks = 0;
void check(bool cond, const char* what) {
    ++g_checks;
    if (!cond) {
        std::fprintf(stderr, "[FAIL] %s\n", what);
        std::exit(1);
    }
}

void test_topics() {
    check(agent_topic("foreman", AgentFrame::Token) == "agent.foreman.token",
          "agent token topic");
    check(agent_topic("foreman", AgentFrame::Done) == "agent.foreman.done",
          "agent done topic");
    check(agent_topic("foreman", AgentFrame::Error) == "agent.foreman.error",
          "agent error topic");
    check(run_final_topic("run-42") == "run.run-42.final", "run final topic");
    // Delimiter/space in an id must not break the grammar.
    check(agent_topic("a.b c", AgentFrame::Token) == "agent.a_b_c.token",
          "sanitize dots and spaces");
    check(agent_topic("", AgentFrame::Done) == "agent._.done", "sanitize empty");
}

// Two-frame send: [topic, payload].
void send_frame(zmq::socket_t& s, const std::string& topic,
                const std::string& payload) {
    s.send(zmq::buffer(topic), zmq::send_flags::sndmore);
    s.send(zmq::buffer(payload), zmq::send_flags::none);
}
}  // namespace

int main() {
    test_topics();

    zmq::context_t ctx{1};

    // ── Broker thread: XSUB(frontend) ↔ XPUB(backend) ─────────────────────────
    std::thread broker([&ctx] {
        try {
            zmq::socket_t fe{ctx, zmq::socket_type::xsub};
            zmq::socket_t be{ctx, zmq::socket_type::xpub};
            be.set(zmq::sockopt::xpub_verbose, 1);
            fe.bind(bind_xsub(kTestXsub));
            be.bind(bind_xpub(kTestXpub));
            zmq::proxy(fe, be);
        } catch (const zmq::error_t& e) {
            if (e.num() != ETERM)
                std::fprintf(stderr, "[broker] %s\n", e.what());
        }
    });

    // ── Observer (SUB) and worker (PUB) ───────────────────────────────────────
    zmq::socket_t sub{ctx, zmq::socket_type::sub};
    sub.connect(connect_xpub("127.0.0.1", kTestXpub));
    sub.set(zmq::sockopt::subscribe, kAgentPrefix);  // "agent."

    zmq::socket_t pub{ctx, zmq::socket_type::pub};
    pub.connect(connect_xsub("127.0.0.1", kTestXsub));

    // SUB is a slow joiner: let the connection + subscription propagate through
    // the XPUB_VERBOSE broker before the first publish, else it is dropped.
    std::this_thread::sleep_for(std::chrono::milliseconds(250));

    const std::string topic = agent_topic("foreman", AgentFrame::Token);
    const std::string payload = "hello";
    send_frame(pub, topic, payload);

    sub.set(zmq::sockopt::rcvtimeo, 2000);  // fail loudly instead of hanging
    zmq::message_t f0, f1;
    auto r0 = sub.recv(f0);
    check(r0.has_value(), "received topic frame (no timeout)");
    bool more = sub.get(zmq::sockopt::rcvmore);
    check(more, "topic frame has a payload frame following");
    auto r1 = sub.recv(f1);
    check(r1.has_value(), "received payload frame");

    check(f0.to_string() == topic, "round-trip topic matches");
    check(f1.to_string() == payload, "round-trip payload matches");

    ctx.shutdown();  // unblock the proxy (ETERM)
    broker.join();

    std::printf("[PASS] %d checks; token frame round-tripped worker→broker→observer\n",
                g_checks);
    return 0;
}
