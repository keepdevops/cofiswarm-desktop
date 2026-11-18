#pragma once
// What the user reads when an engine fails a streaming request, either with an
// HTTP error or with an error frame after the stream has started.

#include "json.hpp"

#include <iostream>
#include <string>

namespace agent_stream {

// llama.cpp's words when the context shared by every request it is serving runs
// out mid-generation. It then fails all of them at once, so on its own the
// message reads as if this one prompt were too big.
inline const char* const SHARED_CONTEXT_FULL = "Context size has been exceeded.";

inline std::string explain_engine_message(const std::string& message) {
    if (message == SHARED_CONTEXT_FULL)
        return "the engine ran out of context while serving several agents at once, and "
               "stopped all of them. Run fewer agents on this engine at a time, shorten "
               "the prompt, or raise its Context.";
    return message;
}

// The engine's own message from an `{"error": …}` body, or "" if there is none.
inline std::string engine_error_message(const nlohmann::json& err) {
    if (!err.is_object() || !err.contains("error")) return "";
    const nlohmann::json& e = err["error"];
    if (e.is_string()) return e.get<std::string>();
    if (e.is_object()) return e.value("message", "");
    return "";
}

// Pulls the engine's own words out of its error body. A body we can't read still
// reports the status, so a failed request never looks like an empty reply.
inline std::string engine_error_text(const std::string& agent_name, int status,
                                     const std::string& body) {
    using json = nlohmann::json;
    json err = json::parse(body, nullptr, /*allow_exceptions=*/false);
    std::string message = engine_error_message(err);
    if (err.is_object() && err.contains("error") && err["error"].is_object()) {
        const json& e = err["error"];
        // llama.cpp's reply for a prompt larger than the context window.
        if (e.value("type", "") == "exceed_context_size_error") {
            const long need = e.value("n_prompt_tokens", -1L);
            const long ctx = e.value("n_ctx", -1L);
            if (need > 0 && ctx > 0) {
                std::cerr << "[agent_stream] " << agent_name << " HTTP " << status
                          << ": " << need << " tokens over a context of " << ctx << std::endl;
                return "Agent " + agent_name + ": this prompt is too long. It needs "
                     + std::to_string(need) + " tokens, but the model's context holds "
                     + std::to_string(ctx) + ". Shorten the prompt or raise this agent's Context.";
            }
        }
    }
    std::cerr << "[agent_stream] " << agent_name << " HTTP " << status << ": "
              << (message.empty() ? "unreadable error body" : message) << std::endl;
    if (message == SHARED_CONTEXT_FULL)
        return "Agent " + agent_name + ": " + explain_engine_message(message);
    std::string text = "Agent " + agent_name + ": the engine returned HTTP " + std::to_string(status);
    return message.empty() ? text + "." : text + ": " + message;
}

// A reply the context cut off before any answer (finish_reason "length" with
// nothing but whitespace): a reasoning model spent the room left after the
// prompt on its thinking. Shown instead of an empty reply.
inline std::string out_of_room_text(const std::string& agent_name, long prompt_tokens,
                                    long total_tokens) {
    std::cerr << "[agent_stream] " << agent_name << " ran out of context before answering ("
              << prompt_tokens << " prompt tokens, " << total_tokens << " in all)" << std::endl;
    std::string text = "Agent " + agent_name + ": ran out of context before answering";
    if (prompt_tokens > 0 && total_tokens > 0)
        text += ". The prompt took " + std::to_string(prompt_tokens) + " of "
              + std::to_string(total_tokens) + " tokens, which left too little room for a reply";
    return text + ". Shorten the prompt or raise this agent's Context.";
}

// An engine error as streamed to the screen. After part of a reply it starts its
// own paragraph, so it does not read as the reply's last sentence.
inline std::string engine_notice(bool after_text, const std::string& message) {
    return after_text ? "\n\n" + message : message;
}

// The same for an error frame that ended a stream already under way.
inline std::string engine_stream_error_text(const std::string& agent_name,
                                            const std::string& payload) {
    using json = nlohmann::json;
    const std::string message =
        engine_error_message(json::parse(payload, nullptr, /*allow_exceptions=*/false));
    std::cerr << "[agent_stream] " << agent_name << " stopped mid-reply: "
              << (message.empty() ? "unreadable error frame" : message) << std::endl;
    if (message.empty())
        return "Agent " + agent_name + ": the engine stopped this reply with an unreadable error.";
    if (message == SHARED_CONTEXT_FULL)
        return "Agent " + agent_name + ": " + explain_engine_message(message);
    return "Agent " + agent_name + ": the engine stopped this reply: " + message;
}

} // namespace agent_stream
