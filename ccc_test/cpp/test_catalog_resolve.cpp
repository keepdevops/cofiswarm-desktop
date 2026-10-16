#include "proxy_catalog_resolve.h"

#include <cassert>
#include <iostream>

int main() {
    nlohmann::json cat = nlohmann::json::array({
        {{"name", "qwen2.5-coder-7b-instruct-q4_k_m"},
         {"path", "/m/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf"},
         {"backend", "llama"}},
        {{"name", "Phi-3-mini-4k-instruct-q4"},
         {"path", "/m/small/Phi-3-mini-4k-instruct-q4.gguf"},
         {"backend", "llama"}},
        {{"name", "Llama-3.2-1B-Instruct-4bit"},
         {"path", "/m/MLX/Llama-3.2-1B-Instruct-4bit"},
         {"backend", "mlx"}},
    });

    // Bare catalogue name.
    assert(proxy_catalog_resolve(cat, "qwen2.5-coder-7b-instruct-q4_k_m", "")
           == "/m/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf");
    // Recipe path, missing Q5 → unique family Q4.
    assert(proxy_catalog_resolve(cat,
           "/opt/cofiswarm-desktop/models/medium/Qwen2.5-Coder-7B-Instruct-Q5_K_M.gguf",
           "/opt/cofiswarm-desktop/models/medium/Qwen2.5-Coder-7B-Instruct-Q5_K_M.gguf")
           == "/m/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf");
    // Different family (Phi-4 vs Phi-3) does not silently swap.
    assert(proxy_catalog_resolve(cat,
           "/opt/cofiswarm-desktop/models/small/Phi-4-mini-instruct-Q4_K_M.gguf",
           "/opt/cofiswarm-desktop/models/small/Phi-4-mini-instruct-Q4_K_M.gguf")
           .empty());
    // Bare MLX dir name.
    assert(proxy_catalog_resolve(cat, "Llama-3.2-1B-Instruct-4bit", "")
           == "/m/MLX/Llama-3.2-1B-Instruct-4bit");

    nlohmann::json two_qwen = cat;
    two_qwen.push_back({{"name", "Qwen2.5-Coder-7B-Instruct-Q8_0"},
                        {"path", "/m/medium/Qwen2.5-Coder-7B-Instruct-Q8_0.gguf"},
                        {"backend", "llama"}});
    assert(proxy_catalog_resolve(two_qwen,
           "/opt/cofiswarm-desktop/models/medium/Qwen2.5-Coder-7B-Instruct-Q5_K_M.gguf",
           "/x/Qwen2.5-Coder-7B-Instruct-Q5_K_M.gguf")
           .empty());

    std::cout << "test_catalog_resolve: all assertions passed\n";
    return 0;
}
