// broker.cpp — Sprint 60 ZMQ Subject→Observer broker.
//
// A many-to-many forwarding device: producers (agent workers) PUB token/done/
// error frames into the XSUB frontend; consumers (SSE gateway, metrics, logger,
// synthesis reducer) SUB from the XPUB backend. The broker is topic-agnostic —
// it forwards frames and propagates subscriptions, so observers attach and
// detach without the producer ever knowing they exist.
//
//   workers ──PUB──▶ XSUB:5560  [broker]  XPUB:5561 ──SUB──▶ observers
//
// Ports: MATRIX_ZMQ_XSUB / MATRIX_ZMQ_XPUB (defaults 5560 / 5561).
// Shutdown: SIGINT/SIGTERM → ctx.shutdown() unblocks the proxy (ETERM).
#include "zmq_topics.h"

#include <zmq.hpp>

#include <atomic>
#include <csignal>
#include <cstdlib>
#include <iostream>
#include <string>

namespace {

// The proxy blocks in zmq_proxy(); shutting the context down is the only safe
// way to unblock it from a signal handler. Hold the live context here so the
// async-signal-safe handler can reach it.
std::atomic<zmq::context_t*> g_ctx{nullptr};

extern "C" void on_signal(int) {
    if (zmq::context_t* ctx = g_ctx.load()) {
        // zmq_ctx_shutdown is documented async-signal-safe; it forces blocking
        // socket calls (incl. the proxy) to return with ETERM.
        zmq_ctx_shutdown(ctx->handle());
    }
}

int port_from_env(const char* var, int fallback) {
    const char* e = std::getenv(var);
    if (!e || !*e) return fallback;
    char* end = nullptr;
    long v = std::strtol(e, &end, 10);
    if (end == e || v < 1 || v > 65535) {
        std::cerr << "[zmq-broker] WARN " << var << "='" << e
                  << "' is not a valid port; using " << fallback << "\n";
        return fallback;
    }
    return static_cast<int>(v);
}

}  // namespace

int main() {
    using namespace matrix::zmqbus;

    const int xsub_port = port_from_env("MATRIX_ZMQ_XSUB", kDefaultXsubPort);
    const int xpub_port = port_from_env("MATRIX_ZMQ_XPUB", kDefaultXpubPort);

    try {
        zmq::context_t ctx{1};
        g_ctx.store(&ctx);

        std::signal(SIGINT, on_signal);
        std::signal(SIGTERM, on_signal);

        zmq::socket_t frontend{ctx, zmq::socket_type::xsub};
        zmq::socket_t backend{ctx, zmq::socket_type::xpub};

        // XPUB_VERBOSE so every (re)subscription from a late-joining observer is
        // forwarded upstream — without it, only the first SUB for a prefix
        // propagates and observers that attach mid-run get silently starved.
        const int verbose = 1;
        backend.set(zmq::sockopt::xpub_verbose, verbose);

        const std::string fe = bind_xsub(xsub_port);
        const std::string be = bind_xpub(xpub_port);
        frontend.bind(fe);
        backend.bind(be);

        std::cerr << "[zmq-broker] up  XSUB(producers)=" << fe
                  << "  XPUB(observers)=" << be << "\n";

        // Blocks until the context is shut down by a signal (returns via ETERM).
        zmq::proxy(frontend, backend);

        std::cerr << "[zmq-broker] proxy returned; shutting down\n";
        return 0;
    } catch (const zmq::error_t& e) {
        // ETERM: context shut down. EINTR: the signal interrupted the proxy's
        // blocking syscall before libzmq observed the shutdown. Both only reach
        // us via our SIGINT/SIGTERM handler, so both are a clean stop.
        if (e.num() == ETERM || e.num() == EINTR) {
            std::cerr << "[zmq-broker] terminated cleanly\n";
            return 0;
        }
        std::cerr << "[zmq-broker] FATAL zmq error: " << e.what()
                  << " (errno=" << e.num() << ")\n";
        return 1;
    } catch (const std::exception& e) {
        std::cerr << "[zmq-broker] FATAL: " << e.what() << "\n";
        return 1;
    }
}
