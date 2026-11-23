#pragma once
// Streaming variant of agent_client. Opens a chat-completions request to a
// single agent with stream=true (llama-server) and invokes on_chunk for each
// incremental token delta. MLX agents do not stream natively — for them the
// full response is delivered as one chunk on completion.
//
// Caller is responsible for thread-safety of on_chunk (this module does not
// serialize callbacks across agents — coordinator multiplexes via its own
// write mutex).

#include "agent.h"

#include <stdexcept>
#include <atomic>
#include <functional>
#include <string>

namespace agent_stream {

// Called per token (or per chunk for MLX). `delta` is the new text only;
// concatenate to assemble the full response. `on_chunk` may be invoked from
// any thread. Empty deltas are not emitted.
using OnChunk = std::function<void(const std::string& delta)>;

// The engine answered with an HTTP error, so there is no reply. what() is written
// for the user. Show it to them, but never pass it on as this agent's output: a
// later agent or the synthesizer would take it for work and invent an answer.
class EngineError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

// Stream a single agent. Returns the full assembled response. Throws EngineError
// when the engine refuses the request. If `cancel` is
// flipped to true mid-stream, the call returns early with whatever has been
// received so far. `cancel` may be null.
// `session_id` records the reply in mlx_session_store for MLX engines; ignored otherwise.
// It never adds history to the request.
std::string stream_agent(const Agent& agent,
                         const std::string& system_prompt,
                         const std::string& prompt,
                         OnChunk on_chunk,
                         std::atomic<bool>* cancel = nullptr,
                         const std::string& session_id = "");

} // namespace agent_stream
