#pragma once
// The SSE forwarder answers 200 text/event-stream before the coordinator's
// status is known. A refusal body ({"error": "..."}) forwarded as is was a bare
// line that the UI's SSE reader skips, so the error never showed. This turns a
// non-200 coordinator reply into one `event: error` frame.
#include "json.hpp"
#include <string>

namespace proxy_sse {

inline std::string error_frame(int status, const std::string& body) {
    std::string msg;
    const auto j = nlohmann::json::parse(body, nullptr, /*allow_exceptions=*/false);
    if (j.is_object() && j.contains("error") && j["error"].is_string())
        msg = j["error"].get<std::string>();
    if (msg.empty())
        msg = "The coordinator refused the request (HTTP " + std::to_string(status) + ").";
    return "event: error\ndata: " + nlohmann::json({{"error", msg}}).dump() + "\n\n";
}

} // namespace proxy_sse
