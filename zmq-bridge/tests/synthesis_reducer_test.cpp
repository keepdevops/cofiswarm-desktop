// synthesis_reducer_test.cpp — Sprint 60 step-4 gate.
//
// The SynthesisReducer replaces threads.join() as the cascade barrier. This
// drives it the way stream_parallel_agents does:
//   1. all participants publish done → wait() returns the full count (release).
//   2. a straggler never publishes → wait() returns < expected before timeout
//      (the per-agent deadline still cancels it; join() backstops correctness).
//   3. token/error frames on the bus do NOT count toward the barrier.
#include "zmq_synthesis_reducer.h"
#include "zmq_topics.h"

#include <zmq.hpp>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <thread>
#include <vector>

using namespace matrix::zmqbus;

namespace {
constexpr int kTestXsub = 15590;
constexpr int kTestXpub = 15591;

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
}  // namespace

int main() {
    setenv("MATRIX_ZMQ_HOST", "127.0.0.1", 1);
    setenv("MATRIX_ZMQ_XPUB", std::to_string(kTestXpub).c_str(), 1);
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

    zmq::socket_t pub{ctx, zmq::socket_type::pub};
    pub.connect(connect_xsub("127.0.0.1", kTestXsub));

    const std::vector<std::string> agents = {"foreman", "sage", "scribe"};
    std::vector<std::string> done_topics;
    for (const auto& a : agents) done_topics.push_back(agent_topic(a, AgentFrame::Done));

    // ── Case 1: all dones → full release ──────────────────────────────────────
    {
        auto reducer = SynthesisReducer::create(done_topics);  // settles subs
        check(static_cast<bool>(reducer), "reducer created");
        // Noise that must NOT count toward the barrier.
        send_frame(pub, agent_topic("foreman", AgentFrame::Token),
                   R"({"agent":"foreman","delta":"hi"})");
        send_frame(pub, agent_topic("sage", AgentFrame::Error),
                   R"({"agent":"sage","error":"x"})");
        for (const auto& a : agents)
            send_frame(pub, agent_topic(a, AgentFrame::Done),
                       std::string("{\"agent\":\"") + a + "\"}");
        const std::size_t seen = reducer->wait(agents.size(),
                                               std::chrono::milliseconds(3000));
        check(seen == agents.size(), "case1: all dones counted, barrier released");
    }

    // ── Case 2: a straggler never finishes → partial count, bounded wait ──────
    {
        auto reducer = SynthesisReducer::create(done_topics);
        check(static_cast<bool>(reducer), "reducer created (case2)");
        // Only two of three publish done.
        send_frame(pub, agent_topic("foreman", AgentFrame::Done), R"({"agent":"foreman"})");
        send_frame(pub, agent_topic("sage", AgentFrame::Done), R"({"agent":"sage"})");
        const auto t0 = std::chrono::steady_clock::now();
        const std::size_t seen = reducer->wait(agents.size(),
                                               std::chrono::milliseconds(600));
        const auto elapsed = std::chrono::steady_clock::now() - t0;
        check(seen == 2, "case2: straggler missing → 2/3 dones");
        check(elapsed >= std::chrono::milliseconds(500),
              "case2: waited out the timeout (bounded, not forever)");
        check(elapsed < std::chrono::milliseconds(2500), "case2: returned near timeout");
    }

    ctx.shutdown();
    broker.join();
    std::printf("[PASS] %d checks; reducer barrier releases on dones, bounded on straggler\n",
                g_checks);
    return 0;
}
