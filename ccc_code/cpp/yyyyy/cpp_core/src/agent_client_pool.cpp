#include "agent_client_pool.h"
#include "agent_client_pool_queue.h"

#include <algorithm>
#include <condition_variable>
#include <map>
#include <mutex>
#include <string>

// ── template-leakage strip ────────────────────────────────────────────────────

std::string strip_template_leakage(std::string s) {
    static const char* markers[] = {
        "<|im_end|>", "<|im_start|>",
        "<|eot_id|>", "<|start_header_id|>",
        "<|endoftext|>",
    };
    size_t cut = std::string::npos;
    for (const char* m : markers) {
        size_t pos = s.find(m);
        if (pos != std::string::npos && pos < cut) cut = pos;
    }
    if (cut != std::string::npos) s.erase(cut);
    while (!s.empty() && (s.back() == '\n' || s.back() == ' ' || s.back() == '\t'))
        s.pop_back();
    return s;
}

// ── per-port concurrency semaphore ───────────────────────────────────────────

struct PortSemaphore {
    // Request-count gate (max_concurrency; 0 = unlimited). The KV token gate is
    // kv_pool::Lease (kv_pool_gate.h).
    int limit = 0, count = 0, waiting = 0;

    std::mutex mu;
    std::condition_variable cv;

    void acquire() {
        if (limit <= 0) return;
        std::unique_lock<std::mutex> lk(mu);
        ++waiting;
        cv.wait(lk, [this] { return count < limit; });
        --waiting;
        ++count;
    }
    bool release_has_waiters() {
        if (limit <= 0) return false;
        std::lock_guard<std::mutex> lk(mu);
        --count;
        cv.notify_one();
        return waiting > 0;
    }
};

static std::map<int, std::unique_ptr<PortSemaphore>> port_semaphores;

// Fold a candidate limit into the running one, keeping the MOST RESTRICTIVE.
// A value of 0 means "unlimited/disabled" (no constraint), so it never tightens
// or loosens the gate; among positive values the smaller wins.
static int fold_most_restrictive(int current, int candidate) {
    if (candidate <= 0) return current;    // 0 = unlimited/disabled → no constraint
    if (current <= 0)   return candidate;  // first real constraint on this port
    return std::min(current, candidate);   // tighten to the tightest positive value
}

void init_port_concurrency(const std::vector<Agent>& agents) {
    // The proxy folds multiple agents onto one model server, so several agents can
    // share a port and therefore ONE physical KV cache. Merge their gates into a
    // single per-port semaphore using the most restrictive limit/budget across the
    // group — one low-cap agent correctly pins the shared server (matches the
    // ctx_cap min-consolidation behavior on the proxy side). Iterating first-wins
    // here silently dropped every co-located agent after the first.
    for (const auto& a : agents) {
        if (a.max_concurrency <= 0) continue;  // unlimited: no gate
        auto& slot = port_semaphores[a.port];
        if (!slot) slot = std::make_unique<PortSemaphore>();
        slot->limit = fold_most_restrictive(slot->limit, a.max_concurrency);
    }
}

void semaphore_acquire(int port) {
    auto it = port_semaphores.find(port);
    if (it != port_semaphores.end()) it->second->acquire();
}

bool semaphore_release_has_waiters(int port) {
    auto it = port_semaphores.find(port);
    if (it == port_semaphores.end()) return false;
    return it->second->release_has_waiters();
}

// ── HTTP client pool ──────────────────────────────────────────────────────────

std::unique_ptr<httplib::Client> pool_checkout(int port, int read_timeout_secs) {
    return pool_queue::checkout(port, read_timeout_secs);
}

void pool_checkin(int port, std::unique_ptr<httplib::Client> cli) {
    pool_queue::checkin(port, std::move(cli));
}
