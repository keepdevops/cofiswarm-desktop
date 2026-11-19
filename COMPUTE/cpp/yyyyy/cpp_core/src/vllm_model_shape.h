#pragma once
// What the vLLM budget (vllm_budget.h) needs from a model directory: the
// weights on disk (*.safetensors, the only format vLLM loads here) and the KV
// cache bytes per token, from config.json:
//   2 (K and V) x num_hidden_layers x num_key_value_heads x head_dim x dtype bytes
// head_dim defaults to hidden_size / num_attention_heads, num_key_value_heads to
// num_attention_heads. MLA models (config has kv_lora_rank) cache one latent per
// token per layer instead: layers x (kv_lora_rank + qk_rope_head_dim) x dtype bytes.
// Sliding-window layers are counted at full length (an overestimate, the safe side).
// A multimodal config's "text_config" is read when the top
// level has no layer count. Read-only (check_layers.py EXEMPT: model config.json).

#include <string>
#include <vector>

struct VllmShape {
    bool ok = false;
    double weight_bytes = 0;
    double kv_bytes_per_token = 0;
    std::string error;  // why it could not be read; empty when ok
};

/** Shape of the model at `model_dir`; fp8_kv = KV cache stored in 1 byte, not 2. */
VllmShape read_vllm_shape(const std::string& model_dir, bool fp8_kv);

/** True when extra_args set --kv-cache-dtype to an fp8 type. */
bool vllm_fp8_kv(const std::vector<std::string>& extra_args);
