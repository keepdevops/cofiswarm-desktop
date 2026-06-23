// zmq_synthesis_reducer.cpp — Sprint 60 step 4 implementation.
#include "zmq_synthesis_reducer.h"

#include "zmq_topics.h"

#include <zmq.hpp>

#include <iostream>
#include <set>
#include <thread>

namespace matrix::zmqbus {

namespace {
int settle_ms() {
    return env_port("MATRIX_ZMQ_CONNECT_SETTLE_MS", 150);  // reuse the clamp
}
}  // namespace

struct SynthesisReducer::Impl {
    zmq::context_t ctx{1};
    zmq::socket_t  sub{ctx, zmq::socket_type::sub};
    std::set<std::string> done_topics;  // expected, for de-dup of stray repeats
};

SynthesisReducer::SynthesisReducer(std::unique_ptr<Impl> impl)
    : impl_(std::move(impl)) {}

SynthesisReducer::~SynthesisReducer() = default;

std::unique_ptr<SynthesisReducer> SynthesisReducer::create(
    const std::vector<std::string>& done_topics) {
    try {
        auto impl = std::make_unique<Impl>();
        const std::string ep =
            connect_xpub(env_host(), env_port("MATRIX_ZMQ_XPUB", kDefaultXpubPort));
        impl->sub.connect(ep);
        // Subscribe to exactly the done topics — no token/error traffic reaches
        // this socket, so wait() never wades through the token flood.
        for (const auto& t : done_topics) {
            impl->sub.set(zmq::sockopt::subscribe, t);
            impl->done_topics.insert(t);
        }
        // Settle the subscriptions through the (XPUB_VERBOSE) broker before
        // producers start, or early done frames are dropped.
        std::this_thread::sleep_for(std::chrono::milliseconds(settle_ms()));
        std::cerr << "[zmq-reducer] SUB " << ep << " for " << done_topics.size()
                  << " done topic(s)\n";
        return std::unique_ptr<SynthesisReducer>(
            new SynthesisReducer(std::move(impl)));
    } catch (const std::exception& e) {
        std::cerr << "[zmq-reducer] ERROR create failed: " << e.what()
                  << " — falling back to join()\n";
        return nullptr;
    }
}

std::size_t SynthesisReducer::wait(std::size_t expected,
                                   std::chrono::milliseconds timeout) {
    std::set<std::string> seen;
    const auto deadline = std::chrono::steady_clock::now() + timeout;
    zmq::pollitem_t items[] = {{impl_->sub.handle(), 0, ZMQ_POLLIN, 0}};
    try {
        while (seen.size() < expected) {
            const auto now = std::chrono::steady_clock::now();
            if (now >= deadline) break;
            const auto remaining =
                std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now);
            zmq::poll(items, 1, remaining);
            if (!(items[0].revents & ZMQ_POLLIN)) continue;  // timed out

            zmq::message_t f0;
            auto r = impl_->sub.recv(f0, zmq::recv_flags::none);
            if (!r.has_value()) continue;
            const std::string topic = f0.to_string();
            // Drain the payload frame so it can't be mistaken for a topic next loop.
            if (impl_->sub.get(zmq::sockopt::rcvmore)) {
                zmq::message_t f1;
                (void)impl_->sub.recv(f1, zmq::recv_flags::none);
            }
            // Count only expected done topics; de-dup in case a frame repeats.
            if (impl_->done_topics.count(topic)) seen.insert(topic);
        }
    } catch (const zmq::error_t& e) {
        if (e.num() != ETERM)
            std::cerr << "[zmq-reducer] ERROR wait: " << e.what() << "\n";
    }
    if (seen.size() < expected)
        std::cerr << "[zmq-reducer] WARN saw " << seen.size() << "/" << expected
                  << " dones before timeout — join() will backstop\n";
    return seen.size();
}

}  // namespace matrix::zmqbus
