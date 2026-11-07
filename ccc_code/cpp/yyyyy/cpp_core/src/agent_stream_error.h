#pragma once
// What the user reads when an engine answers a streaming request with an HTTP error.

#include "json.hpp"

#include <iostream>
#include <string>

namespace agent_stream {

// Pulls the engine's own words out of its error body. A body we can't read still
// reports the status, so a failed request never looks like an empty reply.
inline std::string engine_error_text(const std::string& agent_name, int status,
                                     const std::string& body) {
    using json = nlohmann::json;
    std::string message;
    json err = json::parse(body, nullptr, /*allow_exceptions=*/false);
    if (err.is_object() && err.contains("error")) {
        const json& e = err["error"];
        if (e.is_string()) message = e.get<std::string>();
        else if (e.is_object()) {
            message = e.value("message", "");
            // llama.cpp's reply for a prompt larger than the context window.
            if (e.value("type", "") == "exceed_context_size_error") {
                const long need = e.value("n_prompt_tokens", -1L);
                const long ctx = e.value("n_ctx", -1L);
                if (need > 0 && ctx > 0) {
                    message = "this prompt is too long. It needs " + std::to_string(need)
                            + " tokens, but the model's context holds " + std::to_string(ctx)
                            + ". Shorten the prompt or raise this agent's Context.";
                    std::cerr << "[agent_stream] " << agent_name << " HTTP " << status
                              << ": " << need << " tokens over a context of " << ctx << std::endl;
                    return "Agent " + agent_name + ": " + message;
                }
            }
        }
    }
    std::cerr << "[agent_stream] " << agent_name << " HTTP " << status << ": "
              << (message.empty() ? "unreadable error body" : message) << std::endl;
    std::string text = "Agent " + agent_name + ": the engine returned HTTP " + std::to_string(status);
    return message.empty() ? text + "." : text + ": " + message;
}

} // namespace agent_stream
