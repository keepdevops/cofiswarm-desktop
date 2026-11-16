#include "kv_pool_gate.h"

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>

namespace kv_pool {
namespace {

struct Port {
    std::mutex mu;
    std::condition_variable cv;
    int in_flight = 0;
};

std::mutex g_ports_mu;
std::map<int, std::unique_ptr<Port>> g_ports;

Port& port_state(int port) {
    std::lock_guard<std::mutex> lk(g_ports_mu);
    auto& p = g_ports[port];
    if (!p) p = std::make_unique<Port>();
    return *p;
}

}  // namespace

int estimate(const std::string& system_prompt, const std::string& prompt, int max_tokens) {
    const size_t bytes = system_prompt.size() + prompt.size();
    return static_cast<int>(bytes / 3) + std::max(0, max_tokens);
}

int in_flight(int port) {
    Port& p = port_state(port);
    std::lock_guard<std::mutex> lk(p.mu);
    return p.in_flight;
}

Lease::Lease(int port, int tokens, int pool, const std::atomic<bool>* cancel) : port_(port) {
    if (pool <= 0 || tokens <= 0) { granted_ = true; return; }
    const int want = std::min(tokens, pool);
    Port& p = port_state(port);
    std::unique_lock<std::mutex> lk(p.mu);
    bool waited = false;
    while (p.in_flight + want > pool) {
        if (cancel && cancel->load()) return;
        if (!waited) {
            std::cout << "⏳ [kv-pool] :" << port << " request of ~" << tokens << " tokens waits: "
                      << p.in_flight << " of " << pool << " in use" << std::endl;
            waited = true;
        }
        // Polled so a Stop or deadline (which only sets the flag) ends the wait.
        p.cv.wait_for(lk, std::chrono::milliseconds(100));
    }
    p.in_flight += want;
    held_ = want;
    granted_ = true;
}

Lease::~Lease() {
    if (held_ <= 0) return;
    Port& p = port_state(port_);
    {
        std::lock_guard<std::mutex> lk(p.mu);
        p.in_flight -= held_;
        if (p.in_flight < 0) {
            std::cerr << "❌ [kv-pool] :" << port_ << " in-flight went negative; reset to 0" << std::endl;
            p.in_flight = 0;
        }
    }
    p.cv.notify_all();
}

}  // namespace kv_pool
