// spawn_args::build_llama_args must request a unified KV pool.
// With an explicit --parallel and no --kv-unified, llama.cpp splits -c into
// fixed per-slot shares, so a port whose agents ask for 1024 tokens gave every
// slot exactly 1024 and pipeline/synthesis prompts of 2.5k+ tokens failed.

#include "proxy_configure_spawn_args.h"

#include <algorithm>
#include <cassert>
#include <iostream>

MatrixEnv g_env;  // build_llama_args reads g_env.matrix_slots_dir

static bool has(const std::vector<std::string>& a, const std::string& flag) {
    return std::find(a.begin(), a.end(), flag) != a.end();
}

static std::string after(const std::vector<std::string>& a, const std::string& flag) {
    auto it = std::find(a.begin(), a.end(), flag);
    assert(it != a.end() && it + 1 != a.end());
    return *(it + 1);
}

int main() {
    g_env.matrix_slots_dir = "/tmp/matrix-slots";

    // Two agents at 1024 tokens each (the :8084 reviewer + security group).
    PortGroup g;
    g.model = "/models/llama-8b-Q4.gguf";
    g.context = 1024;
    g.names = {"reviewer", "security"};
    g.flash_attn = true;
    int ctx = 0;
    auto args = spawn_args::build_llama_args(g, "8084", ctx);

    assert(has(args, "--kv-unified"));
    assert(after(args, "--parallel") == "2");
    assert(after(args, "-c") == "2048");   // pool still sized for every slot at once
    assert(ctx == 2048);

    // Explicit parallel override keeps the shared pool too.
    g.parallel = 1;
    args = spawn_args::build_llama_args(g, "8084", ctx);
    assert(has(args, "--kv-unified"));
    assert(after(args, "--parallel") == "1");

    // Cap still truncates the pool; it is shared, so no slot is cut to cap/slots.
    g.parallel = 0;
    g.context = 8192;
    g.ctx_cap = 4096;
    args = spawn_args::build_llama_args(g, "8084", ctx);
    assert(after(args, "-c") == "4096" && ctx == 4096);
    assert(has(args, "--kv-unified"));

    std::cout << "✅ test_llama_spawn_args: all assertions passed\n";
    return 0;
}
