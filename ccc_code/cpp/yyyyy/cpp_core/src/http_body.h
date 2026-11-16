#pragma once
// Request bodies that must be a JSON object. httplib reads the body after its
// pre-routing hook, so each handler parses here instead of calling json::parse:
// invalid JSON or a non-object gets one logged 400 with a plain message rather
// than the library's parse text (or a 500 from a catch-all).

#include "httplib.h"
#include "json.hpp"

#include <iostream>

namespace http_body {

// True with `out` set when the body is a JSON object. Otherwise logs under
// `where`, answers 400, and returns false; the caller just returns.
inline bool parse_object(const httplib::Request& req, httplib::Response& res,
                         nlohmann::json& out, const char* where) {
    out = nlohmann::json::parse(req.body, nullptr, /*allow_exceptions=*/false);
    if (out.is_object()) return true;
    std::cerr << "❌ [" << where << "] refused: request body is not a JSON object ("
              << req.body.size() << " bytes)" << std::endl;
    res.status = 400;
    res.set_content(R"({"error":"request body must be a JSON object"})", "application/json");
    return false;
}

} // namespace http_body
