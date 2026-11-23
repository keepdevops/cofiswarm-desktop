#include "coordinator_routes_architect_stream_modes.h"
#include "agent_deadline.h"
#include "agent_stream.h"
#include "agent_stream_error.h"
#include "recall_cap.h"

#include <atomic>
#include <iostream>
#include <chrono>
#include <cstdlib>
#include <map>
#include <mutex>
#include <thread>

namespace {
static constexpr size_t TOKEN_BATCH_BYTES = 128;

// Per-agent wall-clock budget for the parallel broadcast (cascade/flat). The
// barrier below joins every agent before the synthesizer runs, so one slow or
// degenerate proposer (e.g. a model stuck emitting filler to its max_tokens)
// would otherwise stall the whole run. When the budget elapses we cancel that
// agent's stream, keep whatever it produced, and let the barrier release.
// Override with MATRIX_CASCADE_AGENT_DEADLINE_SECS (0 disables the cap). An agent
// whose read_timeout_secs is raised above the default gets that instead
// (agent_deadline::budget_secs): the reasoner's 900 s used to be cut at this cap.
static int cascade_agent_deadline_secs() {
    if (const char* e = std::getenv("MATRIX_CASCADE_AGENT_DEADLINE_SECS")) {
        char* end = nullptr;
        long v = std::strtol(e, &end, 10);
        if (end != e && v >= 0 && v <= 3600) return static_cast<int>(v);
    }
    return 90;
}
}

namespace {
// One agent's streaming turn: emit batched token events, honor cancel + the
// wall-clock deadline, commit outputs[name] under out_mu, then publish
// agent_done. Shared by the homogeneous broadcast (stream_parallel_agents) and
// the per-node graph layer (stream_parallel_staged) so the token/deadline logic
// lives in one place.
void run_agent_turn(const Agent* a, const std::string& prompt,
                    const std::string& session_id,
                    std::atomic<bool>* cancel,
                    const WriteEventFn& write_event,
                    std::map<std::string, std::string>& outputs,
                    std::mutex& out_mu,
                    std::chrono::steady_clock::time_point start,
                    int cap_secs,
                    std::atomic<bool>& engine_refused) {
    const int budget = agent_deadline::budget_secs(cap_secs, a->read_timeout_secs,
                                                   kDefaultReadTimeoutSecs);
    const bool deadline_on = budget > 0;
    const auto deadline = start + std::chrono::seconds(deadline_on ? budget : 3600);
    std::string assembled;
    std::string batch;
    std::atomic<bool> agent_cancel{cancel && cancel->load()};
    bool timed_out = false;
    auto flush_batch = [&]() {
        if (batch.empty()) return;
        write_event("token",
            nlohmann::json({{"agent", a->name}, {"delta", batch}}).dump());
        batch.clear();
    };
    auto on_chunk = [&](const std::string& delta) {
        assembled += delta;
        batch    += delta;
        if (batch.size() >= TOKEN_BATCH_BYTES) flush_batch();
    };
    try {
        // The timer, not the token callback, enforces the budget: an engine still
        // reading a long prompt sends no tokens to check it against.
        agent_deadline::Timer timer(agent_cancel, cancel, deadline, deadline_on);
        agent_stream::stream_agent(*a, a->system_prompt, prompt, on_chunk,
                                   &agent_cancel, session_id);
        timed_out = timer.timed_out();
    } catch (const agent_stream::EngineError& e) {
        // Shown to the user; `assembled` stays clear of it, so nothing downstream
        // reads the refusal as this agent's work.
        std::cerr << "⚠️ [stream] " << a->name << " engine refused: " << e.what() << std::endl;
        engine_refused.store(true);
        batch += agent_stream::engine_notice(!assembled.empty(), e.what());
    } catch (const std::exception& e) {
        std::cerr << "❌ [stream] " << a->name << " failed: " << e.what() << std::endl;
        flush_batch();
        write_event("error",
            nlohmann::json({{"agent", a->name}, {"error", e.what()}}).dump());
    }
    flush_batch();
    if (timed_out) {
        // Mode-neutral: this per-agent wall-clock cap applies to every parallel
        // fan-out path (router + cascade + pipeline-staged), not just cascade.
        const std::string secs = std::to_string(budget);
        std::cerr << "[stream] " << a->name << " stopped at the " << secs << " s agent time budget"
                  << (assembled.empty() ? " before replying" : "") << std::endl;
        write_event("token", nlohmann::json({{"agent", a->name},
            {"delta", assembled.empty()
                ? "[… no reply within the agent time budget (" + secs + " s). The engine "
                  "may still have been reading the prompt, or serving other agents.]"
                : "\n[… stopped at agent time budget]"}}).dump());
    }
    {
        std::lock_guard<std::mutex> lk(out_mu);
        outputs[a->name] = assembled;
    }
    write_event("agent_done", nlohmann::json({{"agent", a->name}}).dump());
}
}  // namespace

bool stream_parallel_staged(
    const std::vector<std::pair<const Agent*, std::string>>& work,
    std::atomic<bool>* cancel,
    const WriteEventFn& write_event,
    std::map<std::string, std::string>& outputs,
    const std::string& session_id) {
    std::mutex out_mu;
    std::atomic<bool> engine_refused{false};
    const int cap_secs = cascade_agent_deadline_secs();
    const auto start = std::chrono::steady_clock::now();

    std::vector<std::thread> threads;
    threads.reserve(work.size());
    for (const auto& item : work) {
        const Agent* a = item.first;
        const std::string p = item.second;  // copy: outlives the loop iteration
        threads.emplace_back([a, p, &session_id, cancel, &write_event,
                              &outputs, &out_mu, start, cap_secs, &engine_refused]() {
            run_agent_turn(a, p, session_id, cancel, write_event,
                           outputs, out_mu, start, cap_secs, engine_refused);
        });
    }
    for (auto& t : threads) t.join();
    return !engine_refused.load();
}

void stream_parallel_agents(const std::vector<const Agent*>& parallel_agents,
                            const RecallPrompt& prompt,
                            std::atomic<bool>* cancel,
                            const WriteEventFn& write_event,
                            std::map<std::string, std::string>& outputs,
                            const std::string& session_id) {
    std::mutex out_mu;
    std::atomic<bool> engine_refused{false};
    const int cap_secs = cascade_agent_deadline_secs();
    const auto start = std::chrono::steady_clock::now();

    std::vector<std::thread> threads;
    threads.reserve(parallel_agents.size());
    for (const Agent* a : parallel_agents) {
        threads.emplace_back([a, &prompt, &session_id, cancel, &write_event,
                              &outputs, &out_mu, start, cap_secs, &engine_refused]() {
            run_agent_turn(a, recall_cap::wrap_fitting(*a, prompt.for_agent(a->name), prompt.text), session_id, cancel, write_event,
                           outputs, out_mu, start, cap_secs, engine_refused);
        });
    }
    // Synthesis barrier: each producer commits outputs[name] under out_mu
    // before returning, so once every thread is joined every output is in.
    for (auto& t : threads) t.join();
}

// Shared broadcast step for flat and cascade: stream every agent (except the
// designated synthesizer) in parallel. Kept as a helper so each mode below is
// its own method without duplicating the fan-out logic.
static void stream_broadcast_participants(const std::vector<Agent>& agents,
                                          const std::string& synth_name,
                                          const RecallPrompt& prompt,
                                          std::atomic<bool>* cancel,
                                          const WriteEventFn& write_event,
                                          std::map<std::string, std::string>& outputs,
                                          std::vector<std::string>& participants,
                                          const std::string& session_id) {
    std::vector<const Agent*> bcast;
    for (const auto& a : agents) {
        if (a.name == synth_name) continue;
        bcast.push_back(&a);
        participants.push_back(a.name);
    }
    stream_parallel_agents(bcast, prompt, cancel, write_event, outputs, session_id);
}

// flat: broadcast to every agent in parallel.
void run_stream_flat_mode(const std::vector<Agent>& agents,
                          const std::string& synth_name,
                          const RecallPrompt& prompt,
                          std::atomic<bool>* cancel,
                          const WriteEventFn& write_event,
                          std::map<std::string, std::string>& outputs,
                          std::vector<std::string>& participants,
                          const std::string& session_id) {
    stream_broadcast_participants(agents, synth_name, prompt, cancel,
                                  write_event, outputs, participants, session_id);
}

// cascade: parallel broadcast, then a synthesizer reduces all outputs into one.
void run_stream_cascade_mode(const std::vector<Agent>& agents,
                             const std::string& synth_name,
                             const Agent* synth_agent,
                             const RecallPrompt& prompt,
                             std::atomic<bool>* cancel,
                             const WriteEventFn& write_event,
                             std::map<std::string, std::string>& outputs,
                             std::vector<std::string>& participants,
                             const std::string& session_id) {
    stream_broadcast_participants(agents, synth_name, prompt, cancel,
                                  write_event, outputs, participants, session_id);
    run_stream_synthesis(synth_agent, prompt.text, "cascade", participants,
                         outputs, cancel, write_event);
}
