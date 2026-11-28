#pragma once
// POST /api/session/clear and POST /api/mlx/session/clear share one body check
// and one store. A string session_id clears that session; omitted or null
// clears every session. A non-string session_id is 400.

#include "http_body.h"
#include "json.hpp"

#include <iostream>
#include <string>

#ifdef MATRIX_MLX_NATIVE_COORD
#include "mlx_session_store.h"
#endif

namespace session_clear {

inline std::string trim(std::string s) {
    const auto ws = " \t\r\n";
    const auto first = s.find_first_not_of(ws);
    if (first == std::string::npos) return "";
    s.erase(0, first);
    s.erase(s.find_last_not_of(ws) + 1);
    return s;
}

// False when the response is already the 400. Otherwise the body is the
// cleared list or the cleared count.
inline bool answer(const httplib::Request& req, httplib::Response& res, const char* where) {
    nlohmann::json body;
    if (!http_body::parse_object(req, res, body, where)) return false;
    if (body.contains("session_id") && !body["session_id"].is_string()
                                    && !body["session_id"].is_null()) {
        std::cerr << "❌ [" << where << "] refused: 'session_id' must be a string" << std::endl;
        res.status = 400;
        res.set_content(R"({"error":"'session_id' must be a string"})", "application/json");
        return false;
    }
    const std::string session_id = trim(body.value("session_id", std::string("")));
#ifdef MATRIX_MLX_NATIVE_COORD
    if (!session_id.empty()) {
        const bool cleared = mlx_sessions().clear(session_id);
        res.set_content(
            nlohmann::json{{"cleared", cleared ? nlohmann::json::array({session_id})
                                               : nlohmann::json::array()}}.dump(),
            "application/json");
    } else {
        const int count = mlx_sessions().clear_all();
        res.set_content(nlohmann::json{{"cleared_count", count}}.dump(), "application/json");
    }
#else
    if (!session_id.empty())
        res.set_content(R"({"cleared":[]})", "application/json");
    else
        res.set_content(R"({"cleared_count":0})", "application/json");
#endif
    return true;
}

}  // namespace session_clear
