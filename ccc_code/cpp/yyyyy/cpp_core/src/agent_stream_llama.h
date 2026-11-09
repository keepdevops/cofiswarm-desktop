#pragma once
// Inline streaming implementations — included only by agent_stream.cpp.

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
#include "kv_router.h"
#include "kv_slots_reply.h"
#include "agent_inflight.h"
#include "session_context.h"
#include "token_ledger.h"
#include "utf8_sanitize.h"
#ifdef MATRIX_MLX_NATIVE_COORD
#include "mlx_session_store.h"
#endif

#include <atomic>
#include <chrono>
#include <iostream>
#include <string>
#include <thread>

namespace agent_stream {

using json = nlohmann::json;

inline std::string stream_llama(const Agent& agent,
                                const std::string& system_prompt_in,
                                const std::string& prompt_in,
                                OnChunk on_chunk,
                                std::atomic<bool>* cancel) {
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

    std::string accumulated;
    std::string buf;
    std::string last_data;  // MS-72: last non-DONE data: payload for timings/usage
    std::string stream_error;  // an error frame that ended the stream
    bool done = false;

    auto receiver = [&](const char* data, size_t n) -> bool {
        if (cancel && cancel->load()) return false;
        buf.append(data, n);
        // #302: capture the last JSON data: line (skips [DONE]) for real token counts.
        sse::capture_last_json_data(std::string(data, n), last_data);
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

// MS-148: true SSE streaming for mlx_lm.server (stream=true + sse::drain_frames).
// MS-149: session_id injects mlx_session_store history (caller appends user
//         message before calling, so get_messages returns full history including
//         current turn — don't add the current prompt again).
inline std::string stream_mlx(const Agent& agent,
                               const std::string& system_prompt_in,
                               const std::string& prompt_in,
                               OnChunk on_chunk,
                               std::atomic<bool>* cancel = nullptr,
                               const std::string& session_id = "") {
    agent_inflight::Scope inflight(agent.port);
    semaphore_acquire(agent.port);

    auto cli_ptr = stream_pool_checkout(agent.port, agent.read_timeout_secs);
    httplib::Client& cli = *cli_ptr;

    const std::string system_prompt = sanitize_invalid_utf8(system_prompt_in);
    const std::string prompt        = sanitize_invalid_utf8(prompt_in);

    json messages = json::array();
    bool history_injected = false;
#ifdef MATRIX_MLX_NATIVE_COORD
    if (!session_id.empty()) {
        auto hist = mlx_sessions().get_messages(session_id);
        if (!hist.empty()) {
            if (!system_prompt.empty())
                messages.push_back({{"role", "system"}, {"content", system_prompt}});
            for (const auto& m : hist) messages.push_back(m);
            history_injected = true;
        }
    }
#endif
    if (!history_injected) {
        if (!system_prompt.empty())
            messages.push_back({{"role", "system"}, {"content", system_prompt}});
        messages.push_back({{"role", "user"}, {"content", prompt}});
    }

    json body = {
        {"messages",    messages},
        {"max_tokens",  agent.max_tokens},
        {"temperature", agent.temperature},
        {"stream",      true},
        // mlx_lm.server omits `usage` from streamed responses unless this is set
        // (verified on 0.31.3). Without it prompt/completion counts fall back to
        // the char/4 estimate below and prompt-cache reuse is unobservable —
        // mlx-lm exposes no /metrics or /slots, so the final SSE frame is the
        // only place those numbers exist. Unknown body keys are ignored by
        // older builds, so this degrades to the previous behaviour.
        {"stream_options", {{"include_usage", true}}},
        {"stop",        {"<|im_end|>", "<|im_start|>", "<|eot_id|>", "<|endoftext|>"}},
    };

    std::string accumulated;
    std::string buf;
    std::string last_data;  // MS-72: last non-DONE data: payload for usage counts
    std::string stream_error;  // an error frame that ended the stream
    bool done = false;

    auto receiver = [&](const char* data, size_t n) -> bool {
        if (cancel && cancel->load()) return false;
        buf.append(data, n);
        // #302: capture the last JSON data: line (skips [DONE]) for real usage counts.
        sse::capture_last_json_data(std::string(data, n), last_data);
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

    const bool had_waiters = semaphore_release_has_waiters(agent.port);
    if (had_waiters)
        std::this_thread::sleep_for(std::chrono::milliseconds(200));

    if (!res) {
        // A deliberate cancel ends the transfer early; keep what already streamed.
        if (cancel && cancel->load()) {
            std::cerr << "[mlx_stream] " << agent.name << " cancelled" << std::endl;
            return strip_template_leakage(std::move(accumulated));
        }
        std::cerr << "[mlx_stream] " << agent.name << " connect failed" << std::endl;
        throw EngineError("Agent " + agent.name + " (Port "
                          + std::to_string(agent.port) + ") is not responding.");
    }

    stream_pool_checkin(agent.port, std::move(cli_ptr));
    if (res->status != 200) {
        throw EngineError(engine_error_text(agent.name, res->status, buf));
    }
    if (!buf.empty()) { buf += "\n\n"; sse::drain_frames(buf, on_chunk, accumulated, done, &stream_error); }
    if (!stream_error.empty())
        throw EngineError(engine_stream_error_text(agent.name, stream_error));

    auto t_end = std::chrono::steady_clock::now();
    accumulated = strip_template_leakage(std::move(accumulated));
    if (!accumulated.empty()) {
        double secs  = std::chrono::duration<double>(t_end - t_start).count();
        // MS-72: prefer real usage counts; fall back to char estimate
        long ptoks = static_cast<long>((system_prompt.size() + prompt.size()) / 4 + 1);
        long ctoks = static_cast<long>(accumulated.size() / 4 + 1);
        long cached = -1;  // -1 = backend didn't report it; 0 is a real cold-cache value
        if (!last_data.empty()) {
            try {
                auto j = json::parse(last_data);
                if (j.contains("usage")) {
                    auto& u = j["usage"];
                    if (u.contains("prompt_tokens"))     ptoks = u["prompt_tokens"].get<long>();
                    if (u.contains("completion_tokens")) ctoks = u["completion_tokens"].get<long>();
                    // Prompt-cache reuse — the only cache signal mlx-lm exposes.
                    // Mirrors the llama path above (stream_llama).
                    if (u.contains("prompt_tokens_details")
                        && u["prompt_tokens_details"].contains("cached_tokens"))
                        cached = u["prompt_tokens_details"]["cached_tokens"].get<long>();
                }
            } catch (const std::exception& e) {
                std::cerr << "[mlx_stream] " << agent.name
                          << " usage parse failed: " << e.what()
                          << " — falling back to char estimate" << std::endl;
            }
        }
        agent_inflight::record_completion(agent.port, secs, ctoks);
        double ms    = std::chrono::duration<double, std::milli>(t_end - t_start).count();
        agent_metrics::record(agent.name, ms, ctoks, ptoks, cached);
        token_ledger::add(session_context::current(), ptoks, ctoks);
#ifdef MATRIX_MLX_NATIVE_COORD
        // MS-149: record assistant response in the MLX session store
        if (!session_id.empty())
            mlx_sessions().append_message(session_id, "assistant", accumulated);
#endif
    }
    return accumulated;
}

} // namespace agent_stream
