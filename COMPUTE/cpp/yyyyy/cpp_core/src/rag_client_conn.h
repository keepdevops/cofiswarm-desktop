#pragma once
// The one kept pgvector connection, and opening it within a deadline.

#include <libpq-fe.h>

#include <poll.h>

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <exception>
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>

namespace rag_conn {

using Clock = std::chrono::steady_clock;

/// Longest one recall may spend on the database: waiting for the connection, opening
/// it, the query, and the one retry together.
constexpr std::chrono::seconds kDbTimeout{3};

struct Conn {
    std::timed_mutex mu;
    PGconn*          pg = nullptr;
    std::string      current_dsn;

    ~Conn() { close(); }

    /// Never waits for the server: libpq sends its goodbye only if the socket takes it
    /// at once, because open() made the connection non-blocking.
    void close() {
        if (pg) PQfinish(pg);
        pg = nullptr;
    }
    bool holds(const std::string& dsn) const {
        return pg && PQstatus(pg) == CONNECTION_OK && current_dsn == dsn;
    }
};

inline Conn& singleton() {
    static Conn c;
    return c;
}

/// Wait until the connection's socket is ready for `events`; false at the deadline or
/// (logged) when it cannot be polled.
inline bool wait_socket(PGconn* pg, short events, Clock::time_point deadline) {
    for (;;) {
        const auto left = std::chrono::ceil<std::chrono::milliseconds>(deadline - Clock::now()).count();
        if (left <= 0) return false;
        pollfd p{PQsocket(pg), events, 0};
        const int n = p.fd < 0 ? -1 : ::poll(&p, 1, static_cast<int>(left));
        if (n > 0) return true;
        if (n < 0 && (p.fd < 0 || errno != EINTR)) {
            std::cerr << "❌ [rag] cannot poll the database connection" << std::endl;
            return false;
        }
    }
}

/// A non-blocking connection, or null. Logs every failure but the deadline's.
inline PGconn* connect(const std::string& dsn, Clock::time_point deadline) {
    PGconn* pg = PQconnectStart(dsn.c_str());
    if (!pg || PQstatus(pg) == CONNECTION_BAD) {
        // Not libpq's message: for a malformed DSN it quotes the DSN, password included.
        std::cerr << "❌ [rag] connect failed before reaching the server; check RAG_DSN" << std::endl;
        if (pg) PQfinish(pg);
        return nullptr;
    }
    PostgresPollingStatusType next = PGRES_POLLING_WRITING;
    while (next == PGRES_POLLING_WRITING || next == PGRES_POLLING_READING) {
        if (!wait_socket(pg, next == PGRES_POLLING_WRITING ? POLLOUT : POLLIN, deadline)) {
            PQfinish(pg);
            return nullptr;
        }
        next = PQconnectPoll(pg);
    }
    if (next == PGRES_POLLING_OK && PQsetnonblocking(pg, 1) == 0) return pg;
    std::cerr << "❌ [rag] connect failed: " << PQerrorMessage(pg) << std::endl;
    PQfinish(pg);
    return nullptr;
}

/// Open c.pg by the deadline; c.mu must be held. libpq resolves host names with a
/// blocking call, so the connect runs on its own thread, which outlives a caller that
/// gives up and then discards what it opened.
inline bool open(Conn& c, const std::string& dsn, Clock::time_point deadline) {
    struct Attempt {
        std::mutex              mu;
        std::condition_variable cv;
        PGconn*                 pg        = nullptr;
        bool                    done      = false;
        bool                    abandoned = false;
    };
    constexpr int kMaxAttempts = 4;  // more are stuck in a name lookup
    static std::atomic<int> attempts{0};

    c.close();
    if (attempts.fetch_add(1) >= kMaxAttempts) {
        attempts.fetch_sub(1);
        std::cerr << "❌ [rag] connect skipped: earlier attempts are still running" << std::endl;
        return false;
    }
    auto a = std::make_shared<Attempt>();
    try {
        std::thread([a, dsn, deadline] {
            PGconn* pg = nullptr;
            try {
                pg = connect(dsn, deadline);
            } catch (const std::exception& e) {
                std::cerr << "❌ [rag] connect failed: " << e.what() << std::endl;
            }
            {
                std::lock_guard<std::mutex> lk(a->mu);
                a->done = true;
                if (a->abandoned && pg) PQfinish(pg);
                else a->pg = pg;
            }
            a->cv.notify_one();
            attempts.fetch_sub(1);
        }).detach();
    } catch (const std::exception& e) {
        attempts.fetch_sub(1);
        std::cerr << "❌ [rag] connect could not start: " << e.what() << std::endl;
        return false;
    }
    std::unique_lock<std::mutex> lk(a->mu);
    a->cv.wait_until(lk, deadline, [&] { return a->done; });
    a->abandoned = !a->done;
    c.pg = a->pg;
    c.current_dsn = dsn;
    if (!c.pg && Clock::now() >= deadline)
        std::cerr << "❌ [rag] connect timed out" << std::endl;
    return c.pg != nullptr;
}

}  // namespace rag_conn
