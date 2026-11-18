#pragma once
// Inline argument-vector builders for spawn_inference_servers.
// Included only by proxy_configure_spawn.cpp.

#include "proxy_configure_internal.h"
#include "matrix_env.h"
#include <iostream>
#include <string>
#include <vector>

namespace spawn_args {

inline std::vector<std::string> build_llama_args(const PortGroup& g,
                                                   const std::string& ps,
                                                   int& ctx_out) {
    // Slots = explicit per-server override, else one slot per agent. Total ctx
    // scales with slots so the shared KV pool can hold every slot's context at
    // once; capping slots below the agent count also shrinks KV memory — extra
    // agents queue on shared slots.
    const int slots = g.parallel > 0 ? g.parallel : (int)g.names.size();
    int ctx = g.context * slots;
    if (ctx > g.ctx_cap) {
        std::cerr << "[Configure] WARNING: effective ctx "
                  << ctx << " exceeds cap " << g.ctx_cap
                  << " on port " << ps << "; truncating. The cap is the "
                  << "agent's 'ctx_cap' or the [Budget] plan for machine "
                  << "memory (see the [Budget] lines above)." << std::endl;
        ctx = g.ctx_cap;
    }
    ctx_out = ctx;
    // --fit off: llama.cpp b8763 has a contiguity assert bug in the
    // automatic param-fitting path (ggml_reshape_2d); disable it.
    // --kv-unified: with an explicit --parallel, llama.cpp otherwise splits -c
    // into fixed per-slot shares (ctx / slots — 1024 tokens on a port whose
    // agents ask for 1024), and pipeline/synthesis prompts of 2.5k+ tokens
    // fail. A shared pool lets any one slot use the whole context.
    std::vector<std::string> args = {
        "-m", g.model, "-c", std::to_string(ctx), "--port", ps,
        "--n-gpu-layers", std::to_string(g.gpu_layers),
        "--parallel", std::to_string(slots), "--kv-unified",
        "--metrics", "--slot-save-path", g_env.matrix_slots_dir,
        "--fit", "off"
    };
    if (g.flash_attn) {
        args.push_back("--flash-attn"); args.push_back("on");
        // Only emit the default KV cache type when extra_args doesn't already
        // set one. Appending it unconditionally produced a duplicate
        // --cache-type-k flag where the extra_args value silently won (e.g.
        // q4_0), corrupting generation. Let extra_args override cleanly.
        bool ct_override = false;
        for (const auto& ea : g.extra_args)
            if (ea == "--cache-type-k" || ea == "--cache-type-v") { ct_override = true; break; }
        if (!ct_override) {
            args.push_back("--cache-type-k"); args.push_back("q8_0");
            args.push_back("--cache-type-v"); args.push_back("q8_0");
        }
    }
    if (g.n_batch > 0) {
        args.push_back("--batch-size");
        args.push_back(std::to_string(g.n_batch));
    }
    if (!g.draft_model.empty()) {
        args.push_back("--model-draft");
        args.push_back(g.draft_model);
        if (g.draft_max > 0) {
            // --draft-max was REMOVED from llama.cpp; passing it aborts argument
            // parsing ("the argument has been removed") and the server never
            // starts. --spec-draft-n-max is the replacement.
            args.push_back("--spec-draft-n-max");
            args.push_back(std::to_string(g.draft_max));
        }
    }
    // Prompt-cache limit from the memory budget (proxy_memory_budget). Skipped
    // when extra_args sets one, which the budget already counted as fixed.
    if (g.cache_ram_mib >= 0) {
        bool set = false;
        for (const auto& ea : g.extra_args)
            if (ea == "--cache-ram" || ea == "-cram") { set = true; break; }
        if (!set) {
            args.push_back("--cache-ram");
            args.push_back(std::to_string(g.cache_ram_mib));
        }
    }
    for (const auto& ea : g.extra_args) args.push_back(ea);
    return args;
}

} // namespace spawn_args
