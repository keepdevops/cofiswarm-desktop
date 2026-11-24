#pragma once
// One query on the kept pgvector connection, within a deadline.

#include "rag_client_conn.h"

#include <iostream>
#include <string>

namespace rag_conn {

enum class Outcome { Rows, SqlError, Lost, TimedOut };

/// Run SQL on c.pg. The result is set (the caller clears it) for Rows and SqlError.
inline Outcome run_query(Conn& c, const char* sql, int n, const char* const* params,
                         Clock::time_point deadline, PGresult** out) {
    *out = nullptr;
    if (!PQsendQueryParams(c.pg, sql, n, nullptr, params, nullptr, nullptr, 0)) return Outcome::Lost;
    PGresult* res = nullptr;
    const auto fail = [&](Outcome o) {
        if (res) PQclear(res);
        return o;
    };
    for (;;) {
        const int unsent = PQflush(c.pg);
        if (unsent < 0) return fail(Outcome::Lost);
        bool finished = false;
        while (!finished && !PQisBusy(c.pg)) {
            PGresult* r = PQgetResult(c.pg);
            if (!r) finished = true;
            else if (!res) res = r;
            else PQclear(r);
        }
        if (finished) break;
        const short events = unsent ? POLLIN | POLLOUT : POLLIN;
        if (!wait_socket(c.pg, events, deadline))
            return fail(Clock::now() >= deadline ? Outcome::TimedOut : Outcome::Lost);
        if (!PQconsumeInput(c.pg)) return fail(Outcome::Lost);
    }
    if (!res || PQstatus(c.pg) != CONNECTION_OK) return fail(Outcome::Lost);
    *out = res;
    return PQresultStatus(res) == PGRES_TUPLES_OK ? Outcome::Rows : Outcome::SqlError;
}

/// The rows of SQL, or null (logged): the whole of it takes at most kDbTimeout. The
/// caller clears the result; it does not use the connection.
inline PGresult* search(Conn& c, const std::string& dsn, const char* sql, int n,
                        const char* const* params) {
    const auto deadline = Clock::now() + kDbTimeout;
    std::unique_lock<std::timed_mutex> lock(c.mu, deadline);
    if (!lock.owns_lock()) {
        std::cerr << "❌ [rag] search timed out waiting for another recall" << std::endl;
        return nullptr;
    }
    bool kept = c.holds(dsn);
    if (!kept && !open(c, dsn, deadline)) return nullptr;
    for (;;) {
        PGresult* res = nullptr;
        switch (run_query(c, sql, n, params, deadline, &res)) {
            case Outcome::Rows:
                return res;
            case Outcome::SqlError:
                std::cerr << "❌ [rag] search failed: " << PQresultErrorMessage(res) << std::endl;
                PQclear(res);
                return nullptr;
            case Outcome::TimedOut:
                std::cerr << "❌ [rag] search timed out" << std::endl;
                c.close();
                return nullptr;
            case Outcome::Lost:
                std::cerr << (kept ? "⚠️ [rag] kept connection was lost, reconnecting: "
                                   : "❌ [rag] search failed: ")
                          << PQerrorMessage(c.pg) << std::endl;
                c.close();
                // Once: a connection opened just now is not left over from a restart.
                if (!kept || !open(c, dsn, deadline)) return nullptr;
                kept = false;
        }
    }
}

}  // namespace rag_conn
