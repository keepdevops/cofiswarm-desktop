// read_vllm_shape: see vllm_model_shape.h.

#include "vllm_model_shape.h"

#include "json.hpp"

#include <algorithm>
#include <filesystem>
#include <fstream>
#include <system_error>

namespace {

namespace fs = std::filesystem;
using nlohmann::json;

long long int_field(const json& j, const char* key) {
    const auto it = j.find(key);
    return it != j.end() && it->is_number_integer() ? it->get<long long>() : 0;
}

}  // namespace

bool vllm_fp8_kv(const std::vector<std::string>& a) {
    for (size_t i = 0; i + 1 < a.size(); ++i)
        if (a[i] == "--kv-cache-dtype") return a[i + 1].rfind("fp8", 0) == 0;
    return false;
}

VllmShape read_vllm_shape(const std::string& model_dir, bool fp8_kv) {
    VllmShape s;
    const std::string cfg_path = model_dir + "/config.json";
    std::ifstream in(cfg_path);
    if (!in.is_open()) { s.error = "cannot read " + cfg_path; return s; }
    json cfg = json::parse(in, nullptr, /*allow_exceptions=*/false);
    if (!cfg.is_object()) { s.error = "config.json is not a JSON object: " + cfg_path; return s; }
    if (int_field(cfg, "num_hidden_layers") <= 0 && cfg.contains("text_config")
        && cfg["text_config"].is_object())
        cfg = cfg["text_config"];

    const long long layers = int_field(cfg, "num_hidden_layers");
    const int dtype_bytes = fp8_kv ? 1 : 2;
    // MLA (DeepSeek V2/V3, Kimi): vLLM caches one compressed latent plus the
    // rope key per token per layer, shared by every head.
    const long long lora_rank = int_field(cfg, "kv_lora_rank");
    const long long rope_dim = int_field(cfg, "qk_rope_head_dim");
    const long long heads = int_field(cfg, "num_attention_heads");
    long long kv_heads = int_field(cfg, "num_key_value_heads");
    long long head_dim = int_field(cfg, "head_dim");
    if (kv_heads <= 0) kv_heads = heads;
    if (head_dim <= 0 && heads > 0) head_dim = int_field(cfg, "hidden_size") / heads;
    if (layers > 0 && lora_rank > 0) {
        s.kv_bytes_per_token = static_cast<double>(layers) * (lora_rank + std::max(0LL, rope_dim)) * dtype_bytes;
    } else if (layers <= 0 || kv_heads <= 0 || head_dim <= 0) {
        s.error = "config.json lacks num_hidden_layers / num_attention_heads / hidden_size: " + cfg_path;
        return s;
    } else {
        s.kv_bytes_per_token = 2.0 * layers * kv_heads * head_dim * dtype_bytes;
    }

    std::error_code ec;
    for (fs::directory_iterator it(model_dir, ec), end; !ec && it != end; it.increment(ec)) {
        if (it->path().extension() != ".safetensors") continue;
        std::error_code fec;
        const auto n = it->file_size(fec);
        if (!fec) s.weight_bytes += static_cast<double>(n);
    }
    if (ec) { s.error = "cannot list " + model_dir + ": " + ec.message(); return s; }
    if (s.weight_bytes <= 0) { s.error = "no *.safetensors weights in " + model_dir; return s; }
    s.ok = true;
    return s;
}
