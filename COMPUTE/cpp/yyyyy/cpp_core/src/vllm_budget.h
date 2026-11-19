#pragma once
// vLLM GPU sizing: each vLLM server's --gpu-memory-utilization and
// --max-model-len, worked out from the card's VRAM and the model instead of a
// flat 0.75 and the roster's context. Pure (no I/O); the configure path feeds
// it (proxy_vllm_budget_apply.cpp) and applies the result before spawn.
//
// A server needs weights + kVllmOverheadBytes (CUDA graphs, activations) +
// KV for slots x max_len tokens. All vLLM servers together stay within `cap`
// of VRAM. When KV does not fit, every calculated server's length shrinks by
// the same factor, in 256-token steps, down to min(2048, request); below that
// the roster is refused, as it is when weights + overhead alone do not fit.
// A roster-set gpu_mem_util is kept as-is, and so is the default share of a
// server whose model shape is unknown; both count against the cap.

#include <map>
#include <string>
#include <vector>

inline constexpr double kVllmOverheadBytes = 1.5 * 1024 * 1024 * 1024;
inline constexpr double kVllmDefaultUtil = 0.75;
inline constexpr double kVllmDefaultCap = 0.90;
inline constexpr int kVllmMinLen = 2048;
inline constexpr int kVllmLenStep = 256;

struct VllmGroup {
    int port = 0;
    double weight_bytes = 0;        // safetensors on disk; <= 0 = unknown
    double kv_bytes_per_token = 0;  // from config.json; <= 0 = unknown
    int slots = 1;                  // concurrent sequences the server must hold
    int requested_len = 0;          // the roster's context
    double explicit_util = -1;      // roster's gpu_mem_util; < 0 = calculate
};

struct VllmDecision {
    double util = 0;       // 0 when refused: nothing spawns, nothing is reserved
    int max_len = 0;
    bool shrunk = false;
    bool refused = false;
    std::string note;
};

std::map<int, VllmDecision> plan_vllm_shares(const std::vector<VllmGroup>& groups,
                                             double vram_bytes,
                                             double cap = kVllmDefaultCap);
