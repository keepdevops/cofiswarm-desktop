// observer_runtime.cpp — Sprint 60 step 3 implementation.
#include "observer_runtime.h"

#include "zmq_topics.h"

#include <zmq.hpp>

#include <iostream>

namespace matrix::observer {

struct ObserverRuntime::Impl {
    zmq::context_t ctx{1};
    zmq::socket_t  sub{ctx, zmq::socket_type::sub};
    RuntimeConfig  cfg;
};

ObserverRuntime::ObserverRuntime(RuntimeConfig cfg)
    : impl_(std::make_unique<Impl>()) {
    impl_->cfg = std::move(cfg);
    const int port = impl_->cfg.xpub_port > 0 ? impl_->cfg.xpub_port
                                              : zmqbus::kDefaultXpubPort;
    const std::string ep = zmqbus::connect_xpub(impl_->cfg.host, port);
    impl_->sub.connect(ep);

    auto subs = impl_->cfg.subscriptions;
    if (subs.empty()) subs = {zmqbus::kAgentPrefix, zmqbus::kRunPrefix};
    for (const auto& s : subs)
        impl_->sub.set(zmq::sockopt::subscribe, s);

    std::cerr << "[obs-runtime] SUB connected to XPUB " << ep << " ("
              << subs.size() << " subscription(s))\n";
}

ObserverRuntime::~ObserverRuntime() = default;

void ObserverRuntime::add(Observer* obs) {
    if (obs) observers_.push_back(obs);
}

std::uint64_t ObserverRuntime::run() {
    std::uint64_t dispatched = 0;
    zmq::pollitem_t items[] = {
        {impl_->sub.handle(), 0, ZMQ_POLLIN, 0}};
    try {
        while (!stop_.load(std::memory_order_relaxed)) {
            // Poll with a timeout so stop() is observed even when idle.
            zmq::poll(items, 1, std::chrono::milliseconds(impl_->cfg.poll_timeout_ms));
            if (!(items[0].revents & ZMQ_POLLIN)) continue;

            zmq::message_t f0, f1;
            auto r0 = impl_->sub.recv(f0, zmq::recv_flags::none);
            if (!r0.has_value()) continue;
            const std::string topic = f0.to_string();
            std::string payload;
            if (impl_->sub.get(zmq::sockopt::rcvmore)) {
                auto r1 = impl_->sub.recv(f1, zmq::recv_flags::none);
                if (r1.has_value()) payload = f1.to_string();
            } else {
                std::cerr << "[obs-runtime] WARN single-frame message topic='"
                          << topic << "' (no payload)\n";
            }

            for (Observer* o : observers_) {
                try {
                    o->on_frame(topic, payload);
                } catch (const std::exception& e) {
                    // One misbehaving observer must not starve the others.
                    std::cerr << "[obs-runtime] ERROR observer '" << o->name()
                              << "' threw on " << topic << ": " << e.what() << "\n";
                }
            }
            ++dispatched;
        }
    } catch (const zmq::error_t& e) {
        if (e.num() != ETERM)
            std::cerr << "[obs-runtime] FATAL zmq: " << e.what() << "\n";
    }
    return dispatched;
}

void ObserverRuntime::stop() {
    stop_.store(true, std::memory_order_relaxed);
}

}  // namespace matrix::observer
