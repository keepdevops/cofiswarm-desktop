#include "coordinator_routes_architect_synthesis.h"
#include "agent_stream.h"
#include "agent_stream_error.h"
#include "synthesis_budget.h"
#include "synthesis_tiered.h"
#include "utf8_sanitize.h"

#include <iostream>

void run_stream_synthesis(
    const Agent* synth_agent,
    const std::string& prompt,
    const std::string& mode,
    const std::vector<std::string>& contributors,
    std::map<std::string, std::string>& outputs,
    std::atomic<bool>* cancel,
    const WriteEventFn& write_event)
{
    if (!synth_agent || contributors.empty()) return;

    std::vector<std::pair<std::string, std::string>> pairs;
    pairs.reserve(contributors.size());
    for (const auto& nm : contributors)
        if (!outputs[nm].empty()) pairs.push_back({nm, outputs[nm]});
    if (pairs.empty()) {
        std::cerr << "[synthesis] " << synth_agent->name
                  << " skipped: no agent produced a reply" << std::endl;
        return;
    }

    write_event("synthesis_start",
        json({{"agent", synth_agent->name}}).dump());

    if (synthesis_tiered::enabled_via_env()) {
        std::string final_text = synthesis_tiered::reduce_pairwise(
            *synth_agent, prompt, std::move(pairs), mode == "pipeline");
        final_text = sanitize_invalid_utf8(final_text);
        constexpr size_t kChunk = 120;
        for (size_t i = 0; i < final_text.size();) {
            size_t n = utf8_safe_prefix_len(final_text.substr(i), kChunk);
            if (n == 0) n = std::min(kChunk, final_text.size() - i);
            std::string delta = final_text.substr(i, n);
            write_event("token",
                json({{"agent", synth_agent->name}, {"delta", delta}}).dump());
            i += n;
        }
        // The merged answer is the run's final: saved as _final, read by follow-ups.
        if (!final_text.empty()) outputs[synth_agent->name] = final_text;
    } else {
        std::string sp = synthesis_budget::build_stream_synthesis_prompt(
            prompt, pairs, synth_agent);
        bool streamed = false;
        auto on_chunk = [&](const std::string& delta) {
            streamed = true;
            write_event("token",
                json({{"agent", synth_agent->name}, {"delta", delta}}).dump());
        };
        try {
            const std::string merged = agent_stream::stream_agent(*synth_agent,
                synth_agent->system_prompt, sp, on_chunk, cancel);
            // Not on a failure: an engine notice is not the run's answer.
            if (!merged.empty()) outputs[synth_agent->name] = merged;
        } catch (const agent_stream::EngineError& e) {
            std::cerr << "⚠️ [synthesis] " << synth_agent->name << " engine refused: " << e.what() << std::endl;
            write_event("token", json({{"agent", synth_agent->name},
                {"delta", agent_stream::engine_notice(streamed, e.what())}}).dump());
        } catch (const std::exception& e) {
            std::cerr << "❌ [synthesis] " << synth_agent->name << " failed: " << e.what() << std::endl;
            write_event("error",
                json({{"agent", synth_agent->name}, {"error", e.what()}}).dump());
        }
    }
    write_event("agent_done",
        json({{"agent", synth_agent->name}}).dump());
}
