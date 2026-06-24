// parity_test.cpp — Sprint 60 step-5 gate (observer-zmq-parity).
//
// Proves the ZMQ path reproduces the HTTP/SSE path byte-for-byte using the real
// production components — EventPublisher (coordinator seam), the XSUB/XPUB
// broker, SseGateway + ObserverRuntime (observers), and SynthesisReducer.
//
// A fixed scripted architect run (3 agents, interleaved token batches, per-agent
// done, one synthesized final) is driven through:
//   A. the HTTP path  — frames rendered by the SAME inline framing as
//      coordinator_routes_architect_stream.cpp, reassembled as an SSE client.
//   B. the ZMQ path   — the identical seam calls go through EventPublisher →
//      broker → SseGateway; the reconstructed SSE frames are reassembled.
//
// Gate: reassembled {agents, final} are byte-identical AND the event-name
// sequence matches (this catches any topic↔event inversion bug, e.g. .done).
// The SynthesisReducer must release on the bus dones (no join()).
#include "observer_runtime.h"
#include "observers.h"
#include "zmq_event_publisher.h"
#include "zmq_synthesis_reducer.h"
#include "zmq_topics.h"

#include "json.hpp"

#include <zmq.hpp>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using namespace matrix::zmqbus;
using matrix::observer::ObserverRuntime;
using matrix::observer::RuntimeConfig;
using matrix::observer::SseGateway;

namespace {
constexpr int kXsub = 15600;
constexpr int kXpub = 15601;
const std::string kRunId = "parity-run";

int g_checks = 0;
void check(bool cond, const char* what) {
    ++g_checks;
    if (!cond) { std::fprintf(stderr, "[FAIL] %s\n", what); std::exit(1); }
}

// One seam call, exactly as stream_parallel_agents / the synthesizer emit them.
struct SeamCall { std::string event, data; };

// The fixed run. Interleaved across agents to mimic concurrent streaming; the
// final frame carries no "agent" (a run-level synth event).
std::vector<SeamCall> scripted_run() {
    auto tok = [](const std::string& a, const std::string& d) {
        return SeamCall{"token",
            nlohmann::json({{"agent", a}, {"delta", d}}).dump()};
    };
    auto done = [](const std::string& a) {
        return SeamCall{"agent_done", nlohmann::json({{"agent", a}}).dump()};
    };
    return {
        tok("foreman", "The "), tok("sage", "A "),    tok("scribe", "Once "),
        tok("foreman", "answer"), tok("sage", "view"), tok("scribe", "more"),
        tok("foreman", "."), done("foreman"),
        tok("sage", "."), done("sage"),
        tok("scribe", "."), done("scribe"),
        {"final", nlohmann::json({{"final", "Synthesized: 3 views merged."}}).dump()},
    };
}

// Reassembled run result — what an SSE client reconstructs from the frame stream.
struct Assembled {
    std::map<std::string, std::string> agents;  // agent → concatenated delta
    std::string final;
    std::vector<std::string> event_seq;         // ordered event names
};

// The exact inline framing used by the coordinator's SSE writer.
std::string sse_frame(const std::string& event, const std::string& data) {
    return "event: " + event + "\ndata: " + data + "\n\n";
}

// Parse one "event: E\ndata: D\n\n" frame and fold it into `out` (SSE client).
void reassemble(const std::string& frame, Assembled& out) {
    const auto nl = frame.find('\n');
    const std::string event = frame.substr(7, nl - 7);          // after "event: "
    const auto dstart = frame.find("data: ") + 6;
    const auto dend = frame.find("\n\n", dstart);
    const std::string data = frame.substr(dstart, dend - dstart);
    out.event_seq.push_back(event);
    auto j = nlohmann::json::parse(data);
    if (event == "token")
        out.agents[j["agent"].get<std::string>()] += j["delta"].get<std::string>();
    else if (event == "final")
        out.final = j["final"].get<std::string>();
}
}  // namespace

int main() {
    const auto run = scripted_run();

    // ── Path A: HTTP/SSE reference ────────────────────────────────────────────
    Assembled a;
    for (const auto& c : run) reassemble(sse_frame(c.event, c.data), a);

    // ── Path B: ZMQ via real publisher → broker → SseGateway ──────────────────
    setenv("MATRIX_ZMQ_BUS", "1", 1);
    setenv("MATRIX_ZMQ_HOST", "127.0.0.1", 1);
    setenv("MATRIX_ZMQ_XSUB", std::to_string(kXsub).c_str(), 1);
    setenv("MATRIX_ZMQ_XPUB", std::to_string(kXpub).c_str(), 1);
    setenv("MATRIX_ZMQ_CONNECT_SETTLE_MS", "300", 1);

    zmq::context_t ctx{1};
    std::thread broker([&ctx] {
        try {
            zmq::socket_t fe{ctx, zmq::socket_type::xsub};
            zmq::socket_t be{ctx, zmq::socket_type::xpub};
            be.set(zmq::sockopt::xpub_verbose, 1);
            fe.bind(bind_xsub(kXsub));
            be.bind(bind_xpub(kXpub));
            zmq::proxy(fe, be);
        } catch (const zmq::error_t& e) {
            if (e.num() != ETERM) std::fprintf(stderr, "[broker] %s\n", e.what());
        }
    });

    Assembled b;
    std::mutex mu;
    SseGateway gateway([&](const std::string& frame) {
        std::lock_guard<std::mutex> lk(mu);
        reassemble(frame, b);
    });

    RuntimeConfig cfg;
    cfg.xpub_port = kXpub;
    cfg.poll_timeout_ms = 25;
    ObserverRuntime runtime(cfg);
    runtime.add(&gateway);
    std::thread runner([&] { runtime.run(); });

    // Reducer subscribes to the run's done topics — the synthesis barrier.
    std::vector<std::string> done_topics = {
        agent_topic("foreman", AgentFrame::Done),
        agent_topic("sage", AgentFrame::Done),
        agent_topic("scribe", AgentFrame::Done)};
    auto reducer = SynthesisReducer::create(done_topics);
    check(static_cast<bool>(reducer), "reducer created");

    // Publisher is the real coordinator seam; tee_to_bus with a null base sink.
    auto pub = EventPublisher::create(kRunId);
    check(static_cast<bool>(pub), "publisher created");

    for (const auto& c : run) pub->publish(c.event, c.data);

    // Synthesis barrier: release on bus dones, not join().
    const std::size_t dones = reducer->wait(3, std::chrono::milliseconds(3000));
    check(dones == 3, "reducer released on 3 bus dones (no join)");

    // Drain the remaining frames (the final arrives after the dones).
    for (int i = 0; i < 80; ++i) {
        { std::lock_guard<std::mutex> lk(mu);
          if (b.event_seq.size() >= run.size()) break; }
        std::this_thread::sleep_for(std::chrono::milliseconds(25));
    }
    runtime.stop();
    runner.join();

    // ── Parity assertions ─────────────────────────────────────────────────────
    std::lock_guard<std::mutex> lk(mu);
    check(b.event_seq.size() == a.event_seq.size(), "same frame count A vs B");
    check(b.event_seq == a.event_seq, "event-name sequence byte-identical (topic inversion ok)");
    check(b.agents == a.agents, "{agents} map byte-identical");
    check(b.final == a.final, "{final} byte-identical");
    check(!a.final.empty() && a.agents.size() == 3, "reference run is non-trivial");

    ctx.shutdown();
    broker.join();
    std::printf("[PASS] %d checks; /api/architect ZMQ path == HTTP path (agents+final byte-identical)\n",
                g_checks);
    return 0;
}
