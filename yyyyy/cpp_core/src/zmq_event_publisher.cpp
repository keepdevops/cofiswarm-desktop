// zmq_event_publisher.cpp — Sprint 60 step 2 implementation.
#include "zmq_event_publisher.h"

#include "json.hpp"
#include "zmq_topics.h"

#include <zmq.hpp>

#include <cstdlib>
#include <iostream>
#include <thread>

namespace matrix::zmqbus {

namespace {

bool bus_enabled() {
    const char* e = std::getenv("MATRIX_ZMQ_BUS");
    return e && (e[0] == '1' || e[0] == 't' || e[0] == 'T');
}

std::string env_or(const char* var, const std::string& fallback) {
    const char* e = std::getenv(var);
    return (e && *e) ? std::string(e) : fallback;
}

int settle_ms() {
    const char* e = std::getenv("MATRIX_ZMQ_CONNECT_SETTLE_MS");
    if (!e || !*e) return 150;
    char* end = nullptr;
    long v = std::strtol(e, &end, 10);
    return (end != e && v >= 0 && v <= 5000) ? static_cast<int>(v) : 150;
}

// Map a seam event name to the bus topic for an agent frame, or fall back to a
// run-scoped topic when the data carries no agent (synthesizer events).
std::string topic_for(const std::string& event, const std::string& data_json,
                      const std::string& run_id) {
    std::string agent;
    try {
        auto j = nlohmann::json::parse(data_json);
        if (j.is_object() && j.contains("agent") && j["agent"].is_string())
            agent = j["agent"].get<std::string>();
    } catch (const std::exception& e) {
        // Malformed payload: don't guess an agent — route to the run topic and
        // log loudly so a schema drift in the seam is never silent.
        std::cerr << "[zmq-pub] WARN unparseable data for event '" << event
                  << "': " << e.what() << "\n";
    }

    if (!agent.empty()) {
        if (event == "token")      return agent_topic(agent, AgentFrame::Token);
        if (event == "agent_done") return agent_topic(agent, AgentFrame::Done);
        if (event == "error")      return agent_topic(agent, AgentFrame::Error);
    }
    // Synthesizer / run-level events (e.g. the final answer) — keep the original
    // event name as the leaf so observers can reconstruct it losslessly.
    return std::string(kRunPrefix) + sanitize(run_id) + "." + sanitize(event);
}

}  // namespace

struct EventPublisher::Impl {
    zmq::context_t ctx{1};
    zmq::socket_t  pub{ctx, zmq::socket_type::pub};
    std::string    run_id;
};

EventPublisher::EventPublisher(std::unique_ptr<Impl> impl)
    : impl_(std::move(impl)) {}

EventPublisher::~EventPublisher() = default;

std::unique_ptr<EventPublisher> EventPublisher::create(const std::string& run_id) {
    try {
        auto impl = std::make_unique<Impl>();
        impl->run_id = run_id;
        // Don't let queued frames pin the socket forever on shutdown.
        impl->pub.set(zmq::sockopt::linger, 200);
        const std::string host = env_or("MATRIX_ZMQ_HOST", "127.0.0.1");
        const int port = [] {
            const char* e = std::getenv("MATRIX_ZMQ_XSUB");
            if (!e || !*e) return kDefaultXsubPort;
            char* end = nullptr;
            long v = std::strtol(e, &end, 10);
            return (end != e && v >= 1 && v <= 65535) ? static_cast<int>(v)
                                                      : kDefaultXsubPort;
        }();
        const std::string ep = connect_xsub(host, port);
        impl->pub.connect(ep);
        // PUB is a slow joiner: frames published before the SUB-side connection
        // completes are silently dropped. Give the handshake a moment so the
        // first token isn't lost.
        std::this_thread::sleep_for(std::chrono::milliseconds(settle_ms()));
        std::cerr << "[zmq-pub] connected to broker XSUB " << ep
                  << " (run " << run_id << ")\n";
        return std::unique_ptr<EventPublisher>(new EventPublisher(std::move(impl)));
    } catch (const std::exception& e) {
        std::cerr << "[zmq-pub] ERROR create failed: " << e.what()
                  << " — falling back to SSE-only\n";
        return nullptr;
    }
}

void EventPublisher::publish(const std::string& event,
                             const std::string& data_json) {
    try {
        const std::string topic = topic_for(event, data_json, impl_->run_id);
        impl_->pub.send(zmq::buffer(topic), zmq::send_flags::sndmore);
        impl_->pub.send(zmq::buffer(data_json), zmq::send_flags::none);
    } catch (const std::exception& e) {
        std::cerr << "[zmq-pub] ERROR publish '" << event << "': " << e.what()
                  << "\n";
    }
}

EventSink tee_to_bus(EventSink base, const std::string& run_id) {
    if (!bus_enabled()) return base;
    std::shared_ptr<EventPublisher> pub = EventPublisher::create(run_id);
    if (!pub) return base;  // unreachable bus → SSE-only (already logged)
    return [base = std::move(base), pub](const std::string& event,
                                         const std::string& data_json) {
        if (base) base(event, data_json);  // SSE path stays source of truth
        pub->publish(event, data_json);
    };
}

}  // namespace matrix::zmqbus
