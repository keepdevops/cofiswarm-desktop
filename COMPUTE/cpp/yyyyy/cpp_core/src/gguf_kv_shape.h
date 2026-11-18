#pragma once
// KV-cache geometry of a GGUF model, read from its header metadata.
//
// The memory budget (proxy_memory_budget) needs bytes of KV cache per token of
// context, which depends on the architecture, not the file size:
//
//   bytes/token = n_layer x n_head_kv x (key_length + value_length) x bytes/elem
//
// Only the header is read, and reading stops as soon as every key is found.

#include <cstdint>
#include <string>

struct GgufKvShape {
    bool ok = false;
    std::string error;         // why ok is false; empty when ok
    std::string arch;          // general.architecture
    int64_t n_layer = 0;       // <arch>.block_count
    int64_t n_head_kv = 0;     // <arch>.attention.head_count_kv (else head_count)
    int64_t key_length = 0;    // <arch>.attention.key_length (else embd / heads)
    int64_t value_length = 0;  // <arch>.attention.value_length (else key_length)

    /** KV elements per token across all layers (K and V together). */
    int64_t elems_per_token() const { return n_layer * n_head_kv * (key_length + value_length); }
};

/** Parse PATH's header. Never throws; on failure ok=false and error says why. */
GgufKvShape read_gguf_kv_shape(const std::string& path);

/** Bytes per cached element for a llama.cpp --cache-type name; 0 if unknown. */
double kv_cache_bytes_per_elem(const std::string& cache_type);
