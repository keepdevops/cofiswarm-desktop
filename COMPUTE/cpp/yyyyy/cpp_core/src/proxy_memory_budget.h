#pragma once
// Size llama-server memory from the machine, not from numbers tuned for one box.
//
// At /api/configure every llama group gets two memory figures:
//   - context (-c): KV cache, in the pool the model runs in. Shrunk, never
//     grown, when the roster asks for more KV than the pool has left after
//     model weights and a per-server overhead.
//   - prompt cache (--cache-ram): host RAM left after all of that, shared out
//     across servers and capped at llama.cpp's own 8192 MiB default. Unset, each
//     server may grow to 8 GiB, so four servers could claim 32 GB of a 36 GB Mac.
//
// Pools: "ram" (host memory) and "vram" (the GPU's memory: a discrete NVIDIA
// card's VRAM, or on Apple Silicon the Metal working-set limit, which is a cap
// on host RAM and so marked shares_host_ram). Based on
// TOTAL memory, not current free, so the same roster always plans the same and
// a reconfigure does not respawn servers because something else used memory.
//
// plan_memory_budget() is pure (no I/O) so it can be tested; the configure path
// gathers its inputs in proxy_memory_budget_apply.cpp.

#include <map>
#include <string>
#include <vector>

namespace memory_budget {

inline constexpr double kRamUsableRatio = 0.78;  // = the UI's RAM_WARN_RATIO
inline constexpr double kVramMarginBytes = 1024.0 * 1024 * 1024;  // llama --fit-target default
inline constexpr double kServerOverheadBytes = 512.0 * 1024 * 1024;  // compute/graph buffers
inline constexpr int kMinCtxPerSlot = 512;
inline constexpr int kCtxStep = 256;
inline constexpr int kMaxCacheRamMib = 8192;  // llama-server's default limit
inline constexpr int kCacheRamStepMib = 256;

struct Pool {
    double total_bytes = 0;     // 0 = unknown: nothing in this pool is sized
    double usable_bytes = 0;    // total minus the margin kept for OS/other apps
    double reserved_bytes = 0;  // claimed by non-llama engines (vLLM gmu, MLX weights)
    // True for a Mac's GPU pool: it is a cap on host RAM, not separate memory,
    // so its weights, KV and reservations also come out of the "ram" pool.
    bool shares_host_ram = false;
};

struct Group {
    int port = 0;
    std::string pool;                 // "ram" or "vram"
    double weight_bytes = 0;          // model (+ draft) file size
    double kv_bytes_per_token = 0;    // 0 = unknown: context left as requested
    int slots = 1;
    int requested_ctx = 0;            // -c the roster asks for (context x slots, capped)
    int fixed_cache_ram_mib = -1;     // >=0 when extra_args already sets --cache-ram
    // Identity, for the plan answer's rows only: the sizing never reads these.
    std::string model;                // model path as the roster names it
    std::string backend;              // "llama"
    std::vector<std::string> agents;  // agent names served by this server
};

struct Decision {
    int ctx = 0;               // -c to use (== requested_ctx unless shrunk)
    int cache_ram_mib = -1;    // --cache-ram to pass; -1 = leave to extra_args
    bool shrunk = false;
    std::string note;          // why, for the [Budget] log line
};

struct PoolSummary {
    double usable_bytes = 0, weights_bytes = 0, kv_requested_bytes = 0, kv_bytes = 0;
    bool known = false;
    // Weights (+ per-server overhead + reservations) alone exceed the pool: no
    // context makes the roster fit. The caller decides whether to refuse.
    bool weights_exceed = false;
};

struct Plan {
    std::map<int, Decision> groups;            // by port
    std::map<std::string, PoolSummary> pools;  // by pool name
};

/** Bytes of a model the GPU holds when gpu_layers of n_layer layers are offloaded.
 *  >= n_layer (or n_layer unknown) = all of it; <= 0 = none. */
double gpu_resident_bytes(double file_bytes, int gpu_layers, int n_layer);

Plan plan_memory_budget(const std::vector<Group>& groups,
                        const std::map<std::string, Pool>& pools);

}  // namespace memory_budget
