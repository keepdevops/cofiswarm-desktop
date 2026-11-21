#pragma once
// llama.cpp streaming implementation — included only by agent_stream.cpp.

#include "agent_client_pool.h"
#include "agent_metrics.h"
#include "agent_client.h"
#include "agent_stream.h"
#include "agent_stream_error.h"
#include "agent_stream_pool.h"
#include "agent_stream_sse.h"
#include "agent_stream_watch.h"
#include "httplib.h"
#include "json.hpp"
#include "sampling_filters.h"
#include "kv_pool_gate.h"
#include "kv_pool_size.h"
#include "kv_router.h"
#include "kv_slots_reply.h"
#include "session_context.h"
#include "token_ledger.h"
#include "utf8_sanitize.h"

#include <atomic>
#include <chrono>
#include <iostream>
#include <string>

namespace agent_stream {

using json = nlohmann::json;

inline std::string stream_llama(const Agent& agent,
                                const std::string& system_prompt_in,
                                const std::string& prompt_in,
                                OnChunk on_chunk,
                                std::atomic<bool>* cancel) {
    // Agents sharing this server share one KV pool; wait for room rather than
    // overflow it and have llama.cpp abort every slot (kv_pool_gate.h).
    kv_pool::Lease lease(agent.port, kv_pool::estimate(system_prompt_in, prompt_in, agent.max_tokens),
                         kv_pool::pool_tokens(agent), cancel);
    if (!lease.granted()) return std::string();  // stopped while waiting
    auto cli_ptr = stream_pool_checkout(agent.port, agent.read_timeout_secs);
    httplib::Client& cli = *cli_ptr;

    const std::string system_prompt = sanitize_invalid_utf8(system_prompt_in);
    const std::string prompt = sanitize_invalid_utf8(prompt_in);
    json messages = json::array();
    if (!system_prompt.empty())
        messages.push_back({{"role", "system"}, {"content", system_prompt}});
    messages.push_back({{"role", "user"}, {"content", prompt}});

    json body = {
        {"messages", messages},
        {"max_tokens", agent.max_tokens},
        {"temperature", agent.temperature},
        {"stream", true},
        {"cache_prompt", true},
        // Ask llama.cpp to emit the final usage/timings frame in streaming mode so
        // we can read prompt_tokens + cached prefix tokens (KV reuse) for meta.
        {"stream_options", {{"include_usage", true}}},
        {"stop", {"<|im_end|>", "<|im_start|>",
                  "<|eot_id|>", "<|start_header_id|>",
                  "<|endoftext|>"}}
    };
    sampling_filters::apply(body);  // explicit, not left to llama-server defaults

    std::string accumulated;
    std::string buf;
    std::string last_data;  // MS-72: last non-DONE data: payload for timings/usage
    std::string stream_error;  // an error frame that ended the stream
    std::string finish_reason; // "length" when the context ran out
    bool done = false;

    auto receiver = [&](const char* data, size_t n) -> bool {
        if (cancel && cancel->load()) return false;
        buf.append(data, n);
        // #302: capture the last JSON data: line (skips [DONE]) for real token counts.
        const std::string chunk(data, n);
        sse::capture_last_json_data(chunk, last_data);
        sse::capture_finish_reason(chunk, finish_reason);
        sse::drain_frames(buf, on_chunk, accumulated, done, &stream_error);
        return true;
    };

    auto t_start = std::chrono::steady_clock::now();
    httplib::Result res;
    {
        CancelWatch watch(cli, cancel);
        res = cli.Post("/v1/chat/completions",
                       httplib::Headers{{"Accept", "text/event-stream"}},
                       body.dump(), "application/json",
                       receiver);
    }

    if (!res) {
        // A deliberate cancel (run-wide stop or per-agent cascade deadline) aborts
        // the transfer mid-stream, which surfaces here as a falsy result. That's
        // not a failure — keep whatever already streamed and return quietly.
        if (cancel && cancel->load()) {
            accumulated = strip_template_leakage(std::move(accumulated));
            return accumulated;
        }
        std::cerr << "[agent_stream] " << agent.name
                  << " stream connect failed" << std::endl;
        throw EngineError("Agent " + agent.name + " (Port "
                          + std::to_string(agent.port) + ") is not responding.");
    }
    stream_pool_checkin(agent.port, std::move(cli_ptr));
    if (res->status != 200) {
        throw EngineError(engine_error_text(agent.name, res->status, buf));
    }
    if (!buf.empty()) {
        buf += "\n\n";
        sse::drain_frames(buf, on_chunk, accumulated, done, &stream_error);
    }
    if (!stream_error.empty())
        throw EngineError(engine_stream_error_text(agent.name, stream_error));
    auto t_end = std::chrono::steady_clock::now();
    accumulated = strip_template_leakage(std::move(accumulated));
    if (finish_reason == "length" && accumulated.find_first_not_of(" \t\r\n") == std::string::npos) {
        // The context ran out before any answer (a reasoning model's thinking took
        // the room the prompt left); say so rather than show an empty reply.
        const json u = json::parse(last_data, nullptr, /*allow_exceptions=*/false);
        const json usage = (u.is_object() && u.contains("usage") && u["usage"].is_object())
                               ? u["usage"] : json::object();
        throw EngineError(out_of_room_text(agent.name, usage.value("prompt_tokens", -1L),
                                           usage.value("total_tokens", -1L)));
    }
    if (!accumulated.empty()) {
        // Affinity is scored against the router's incoming ctx.user_prompt, which
        // carries no system prefix — so record the bare user-side prompt here.
        // Prefixing with system_prompt makes every LCP diverge at byte 0, zeroing
        // the score (see kv_router.h). prefix_cache (actual KV bytes) keeps system.
        kv_router::note_prefix(agent.name, prompt);
        double ms = std::chrono::duration<double, std::milli>(t_end - t_start).count();
        // MS-72: real token counts from the final timings/usage frame. Also capture
        // KV prompt-cache reuse (cached prefix tokens) so meta.timings can report the
        // reused-vs-recomputed ratio. total_ptoks = cached + evaluated.
        long total_ptoks = -1, cached_ptoks = -1;
        long ctoks = static_cast<long>(accumulated.size() / 4 + 1);
        int slot = -1;  // which slot now holds this agent's KV (patched llama-server)
        if (!last_data.empty()) {
            try {
                auto j = json::parse(last_data);
                slot = kv_slots::reply_slot(agent, j);
                if (j.contains("usage")) {
                    const auto& u = j["usage"];
                    if (u.contains("prompt_tokens"))     total_ptoks = u["prompt_tokens"].get<long>();
                    if (u.contains("completion_tokens")) ctoks       = u["completion_tokens"].get<long>();
                    if (u.contains("prompt_tokens_details")
                        && u["prompt_tokens_details"].contains("cached_tokens"))
                        cached_ptoks = u["prompt_tokens_details"]["cached_tokens"].get<long>();
                }
                if (j.contains("timings")) {
                    const auto& t = j["timings"];
                    if (t.contains("cache_n"))          cached_ptoks = t["cache_n"].get<long>();  // authoritative
                    if (t.contains("predicted_n"))      ctoks        = t["predicted_n"].get<long>();
                    // legacy llama.cpp field names (pre-b87xx builds)
                    if (t.contains("tokens_predicted")) ctoks        = t["tokens_predicted"].get<long>();
                    if (t.contains("tokens_evaluated") && total_ptoks < 0)
                        total_ptoks = t["tokens_evaluated"].get<long>()
                                      + (cached_ptoks > 0 ? cached_ptoks : 0);
                }
            } catch (const std::exception& e) {
                std::cerr << "[agent_stream] " << agent.name << ": unreadable final frame: " << e.what() << std::endl;
            }
        }
        if (total_ptoks < 0)
            total_ptoks = static_cast<long>((system_prompt.size() + prompt.size()) / 4 + 1);
        if (ctoks <= 0) { ctoks = 1; for (char c : accumulated) if (c == ' ') ++ctoks; }
        if (slot >= 0) kv_slots::note(agent.port, slot, agent.name, total_ptoks, ctoks, cached_ptoks);
        agent_metrics::record(agent.name, ms, ctoks, total_ptoks, cached_ptoks);
        token_ledger::add(session_context::current(), total_ptoks, ctoks);
    }
    return accumulated;
}

} // namespace agent_stream
