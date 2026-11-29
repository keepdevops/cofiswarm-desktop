#pragma once

#include <string>
#include <vector>

// read_timeout_secs for an agent whose config names none. An agent set above it
// was sized for slow work, which parallel fan-outs honour (agent_deadline.h).
inline constexpr int kDefaultReadTimeoutSecs = 120;

struct Agent {
    std::string name;
    int port;
    int read_timeout_secs;
    int max_tokens;
    std::string system_prompt;
    std::string description;
    std::vector<std::string> tags; // e.g. {"planning"}, {"coding"}, {"review"}
    std::string backend;
    std::string engine; // "llama" (default), "mlx", or "docker"
    std::string model;  // model ID — sent in request body for docker/vllm
    /// MS-161/MS-68: "http" (default), "inproc"/"inprocess", or "auto".
    std::string dispatch = "http";
    /// Quantization label for registry key, e.g. "4bit". Empty → "default".
    std::string quant;
    /// Request Metal flash-attention when embed path supports it (Phase 2).
    bool use_flash_attention = false;

    // Speculative decoding config (llama-server only). The coordinator does
    // not act on these directly — they are recorded so the launch script can
    // pass --model-draft / --draft-max when starting the agent's server, and
    // so /api/agents reports them. Empty draft_model = no speculative decode.
    std::string draft_model;
    int draft_max = 0;

    /// Deployed model context length from swarm-config `context` (inference window).
    int context_window = 8192;

    /// Max simultaneous in-flight requests to this agent's port.
    /// 0 = unlimited (default for llama/vllm).
    /// 1 = serialized (default for mlx, which cannot handle concurrent requests).
    /// >1 = counted semaphore (useful for vllm with known concurrency limits).
    int max_concurrency = 0;

    /// Hard input truncation in tokens (approximate: 4 chars ≈ 1 token).
    /// 0 = no cap (default). Set via agents[].max_input_tokens in swarm-config.
    int max_input_tokens  = 0;
    /// Generation length cap. Maps to num_predict (llama) or max_tokens override.
    /// 0 = use agent.max_tokens (default).
    int max_output_tokens = 0;

    /// Override for the KV pool size that requests to this port are gated
    /// against (kv_pool_gate.h): max prompt+completion tokens in flight across
    /// the agents sharing it. 0 (default) = the llama server's own pool from
    /// /props. Set it on every agent of a port, or they disagree.
    int kv_token_budget = 0;

    /// Inference backend override: "" (legacy), "auto", "llama_metal", "python_mlx".
    /// Opt-in routing (MATRIX_BACKEND_ROUTING) applies in sequential modes only.
    std::string inference_backend;

    /// Per-agent sampling temperature, sent in every inference request body.
    /// Set via agents[].temperature in swarm-config. 0.8 matches llama.cpp's own
    /// native default, so an unset agent behaves exactly as it did pre-feature
    /// (when temperature was never sent and the server used its own default).
    /// A request that names `temperature` overrides this for that run only
    /// (`apply_request_temperature`).
    double temperature = 0.8;

    /// false = server-only: the proxy still spawns this agent's server, but no
    /// mode dispatches to it (filter_agents_for_mode drops it). For backends an
    /// external tool calls directly, e.g. OpenHands. Set via agents[].swarm.
    bool swarm = true;
};

/// Stamp the request's temperature onto every agent that will run. `named` is
/// whether the body included the field: omitted and null leave each agent's own
/// value. 0 is a real sampling value, so it cannot be the "absent" sentinel.
inline void apply_request_temperature(std::vector<Agent>& agents, bool named, double t) {
    if (!named) return;
    for (Agent& a : agents) a.temperature = t;
}
