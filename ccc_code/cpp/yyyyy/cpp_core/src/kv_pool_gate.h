#pragma once
// Per-port KV pool gate. Every llama-server we spawn runs --kv-unified, so the
// agents sharing it draw on ONE pool of `-c` tokens (proxy_configure_spawn_args.h).
// Flat mode sends them all at once; four 3.6k-token prompts on an 8192-token pool
// overflowed it and llama.cpp aborted every slot. A Lease holds a request back
// until its estimate fits beside the ones already running, so they queue instead.

#include <atomic>
#include <string>

namespace kv_pool {

/// Tokens a request may hold in the pool: prompt bytes / 3 (generous for English,
/// about right for CJK, where one character is 3 bytes and roughly one token) plus
/// the generation cap.
int estimate(const std::string& system_prompt, const std::string& prompt, int max_tokens);

/// Tokens currently leased on `port` (for logs and tests).
int in_flight(int port);

class Lease {
public:
    /// Waits until `tokens` fit in `pool` on `port`. A request larger than the
    /// whole pool waits for the pool to empty and then holds all of it, so it runs
    /// alone and the engine refuses it with a clear "too long" error. `pool` <= 0
    /// means the size is unknown: no gate. A set `cancel` ends the wait ungranted.
    Lease(int port, int tokens, int pool, const std::atomic<bool>* cancel);
    ~Lease();
    Lease(const Lease&) = delete;
    Lease& operator=(const Lease&) = delete;

    bool granted() const { return granted_; }
    int held() const { return held_; }

private:
    int port_;
    int held_ = 0;
    bool granted_ = false;
};

}  // namespace kv_pool
