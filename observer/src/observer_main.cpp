// observer_main.cpp — Sprint 60 step 3: standalone observer process.
//
// Attaches LoggerObserver + MetricsObserver to the bus and prints a metrics
// summary on shutdown. SseGateway is exercised in-process by the coordinator
// (step 5) rather than here, so this binary is a passive bus tap for ops/debug.
//
// Endpoint: MATRIX_ZMQ_HOST / MATRIX_ZMQ_XPUB (defaults 127.0.0.1 / 5561).
#include "observer_runtime.h"
#include "observers.h"

#include <csignal>
#include <cstdlib>
#include <iostream>
#include <string>

namespace {
matrix::observer::ObserverRuntime* g_runtime = nullptr;

extern "C" void on_signal(int) {
    if (g_runtime) g_runtime->stop();  // stop() is async-safe (atomic flag)
}

int env_port(const char* var, int fallback) {
    const char* e = std::getenv(var);
    if (!e || !*e) return fallback;
    char* end = nullptr;
    long v = std::strtol(e, &end, 10);
    return (end != e && v >= 1 && v <= 65535) ? static_cast<int>(v) : fallback;
}
}  // namespace

int main() {
    using namespace matrix::observer;

    RuntimeConfig cfg;
    if (const char* h = std::getenv("MATRIX_ZMQ_HOST"); h && *h) cfg.host = h;
    cfg.xpub_port = env_port("MATRIX_ZMQ_XPUB", matrix::zmqbus::kDefaultXpubPort);

    ObserverRuntime runtime(cfg);
    g_runtime = &runtime;
    std::signal(SIGINT, on_signal);
    std::signal(SIGTERM, on_signal);

    LoggerObserver logger;
    MetricsObserver metrics;
    runtime.add(&logger);
    runtime.add(&metrics);

    std::cerr << "[observer] tapping bus; Ctrl-C to stop\n";
    const std::uint64_t n = runtime.run();

    const auto m = metrics.snapshot();
    std::cerr << "[observer] stopped after " << n << " frames"
              << " | tokens=" << m.tokens << " done=" << m.dones
              << " error=" << m.errors << " final=" << m.finals
              << " bytes=" << m.payload_bytes << "\n";
    return 0;
}
