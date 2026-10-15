#pragma once
// Request-path HTTP client pool — included only by agent_client_pool.cpp.

#include "http_client_pool.h"

namespace pool_queue {

inline HttpClientPool& pool() {
    static HttpClientPool instance(4);
    return instance;
}

inline std::unique_ptr<httplib::Client> checkout(int port, int read_timeout_secs) {
    return pool().checkout(port, read_timeout_secs);
}

inline void checkin(int port, std::unique_ptr<httplib::Client> cli) {
    pool().checkin(port, std::move(cli));
}

} // namespace pool_queue
