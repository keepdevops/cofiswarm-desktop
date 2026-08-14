#pragma once

// Per-port, backend-agnostic request telemetry measured at the coordinator:
//   * inflight: request count (queued + active), incremented on entry to
//     call_agent_impl and decremented on exit. Used for queue_depth.
//   * completion stats: EMA of wall-time and decode rate per request, fed by
//     call_agent_impl on success. Used to derive expected_wait_secs and
//     decode_rate_tps for the cluster-of-gauges UI.
//
// Originally written as mlx_inflight, because mlx-lm exposes neither /metrics
// nor /slots and had to be measured from outside. Nothing here is MLX-specific
// and it never was: the llama streaming path (agent_stream_llama.h) and the
// HTTP client both drive it, so on a Linux/CUDA host this is the *only* source
// of queue-depth and decode-rate for llama and vLLM agents. Renamed to
// agent_inflight so the name stops implying it is dead code off Apple Silicon.

namespace agent_inflight {

// Inflight counter ----------------------------------------------------------
void inc(int port);
void dec(int port);
int  get(int port);

// RAII guard for inc/dec around a single request lifetime.
struct Scope {
    int port;
    explicit Scope(int p) : port(p) { inc(port); }
    ~Scope() { dec(port); }
    Scope(const Scope&) = delete;
    Scope& operator=(const Scope&) = delete;
};

// Completion telemetry ------------------------------------------------------
// Record one successful request: secs = wall time spent in /v1/chat/completions,
// completion_tokens = tokens generated (from the response usage block).
// Both EMAs use alpha=0.3 and seed from the first sample. Caller MUST pass
// secs > 0 and tokens >= 0; otherwise the sample is dropped (fail loudly via
// stderr) so a bad measurement can't poison the gauge.
void record_completion(int port, double secs, long completion_tokens);

// Returns -1.0 if no samples yet — pressure.cpp surfaces this as null.
double avg_decode_secs(int port);
double avg_decode_tps(int port);

}  // namespace agent_inflight
