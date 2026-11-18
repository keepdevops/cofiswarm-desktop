#include "proxy_stores.h"
#include "proxy_configure.h"
#include "cari_store/agent_logs_repo.h"
#include "proxy_configure_internal.h"
#include "proxy_configure_spawn_args.h"
#include "proxy_configure_spawn_detach.h"
#include "proxy_reap.h"
#include "matrix_env.h"
#include <filesystem>
#include <cstdio>
#include <iostream>
#include <map>

void spawn_detached(const std::string& bin,
                    const std::vector<std::string>& args,
                    const std::string& log_path,
                    bool use_path_search)
{
    spawn_detach::spawn_detached(bin, args, log_path, use_path_search);
}

void spawn_inference_servers(const std::map<int, PortGroup>& pgs,
                              const std::string& proj)
{
    // Start every server in this pass without waiting for the previous model
    // to finish loading. The old gate held the Launch button for the full load
    // of each model before the next fork (up to 90s apiece). Steady-state
    // memory is the same set of models; health still fails the launch if one
    // of them cannot serve.
    for (const auto& [port, g] : pgs) {
        std::string log = g_stores.agent_logs.path_for_port(port);
        std::string ps  = std::to_string(port);

        if (g.backend == "docker") {
            std::cout << "[Configure] DOCKER :" << port << " model=" << g.model
                      << " [" << spawn_detach::join_names(g.names) << "]\n";
        } else if (g.backend == "mlx") {
            auto mlx_args = proxy_reap::owner_marker_args(g_env.matrix_slots_dir);
            // mlx_lm's own server plus GET /kv (MLX memory, prompt cache per
            // session) for /api/kv/slots. A tree without the script (a stripped
            // install) falls back to the stock server: serving is unchanged,
            // only the KV view is missing.
            const std::string kv_wrapper = proj + "/COMPUTE/backends/mlx_lm_metrics_server.py";
            if (std::filesystem::exists(kv_wrapper)) {
                mlx_args.push_back(kv_wrapper);
            } else {
                std::cerr << "[Configure] MLX :" << port << " " << kv_wrapper
                          << " missing; starting plain mlx_lm server (no /kv)\n";
                mlx_args.insert(mlx_args.end(), {"-m", "mlx_lm", "server"});
            }
            mlx_args.insert(mlx_args.end(),
                {"--model",g.model,"--port",ps,"--host","127.0.0.1"});
            spawn_detach::spawn_detached(g_env.mlx_python, mlx_args, log);
            std::cout << "[Configure] MLX :" << port << " [" << spawn_detach::join_names(g.names) << "]\n";
        } else if (g.backend == "vllm") {
            char gmu_buf[16];
            snprintf(gmu_buf, sizeof(gmu_buf), "%.2f", g.gpu_mem_util);
            // --enable-prefix-caching so POST /reset_prefix_cache (our KV-clear
            // path for vLLM) actually has a cache to reset on every vLLM version
            // (it is default-on only in vLLM V1/≥0.7).
            auto vllm_args = proxy_reap::owner_marker_args(g_env.matrix_slots_dir);
            vllm_args.insert(vllm_args.end(),
                {"-m","vllm.entrypoints.openai.api_server","--model",g.model,
                 "--port",ps,"--host","127.0.0.1","--max-model-len",std::to_string(g.context),
                 "--gpu-memory-utilization",std::string(gmu_buf),
                 "--enable-prefix-caching"});
            spawn_detach::spawn_detached(g_env.vllm_python, vllm_args,
                log, /*use_path_search=*/false);
            std::cout << "[Configure] vLLM :" << port << " gpu_mem=" << gmu_buf
                      << " python=" << g_env.vllm_python
                      << " [" << spawn_detach::join_names(g.names) << "]\n";
        } else if (g.backend == "docker-vllm") {
            char gmu_buf[16];
            snprintf(gmu_buf, sizeof(gmu_buf), "%.2f", g.gpu_mem_util);
            spawn_detach::spawn_detached("docker",
                {"model","run",g.model,"--backend","vllm","--port",ps,
                 "--gpu-memory-utilization",std::string(gmu_buf),
                 "--max-model-len",std::to_string(g.context)},
                log, /*use_path_search=*/true);
            std::cout << "[Configure] DOCKER-vLLM :" << port << " gpu_mem=" << gmu_buf
                      << " [" << spawn_detach::join_names(g.names) << "]\n";
        } else {
            // build_port_groups validates the backend against KNOWN_BACKENDS, so
            // only "llama" can reach here. Say so out loud if that ever stops
            // being true: this branch used to be an unguarded catch-all, which is
            // how an unrecognised id (the UI's "llamacpp") silently became a
            // llama server that the health and metrics paths then misclassified.
            if (g.backend != "llama") {
                std::cerr << "[Configure] BUG: unvalidated backend '" << g.backend
                          << "' reached the llama spawn branch on port " << ps
                          << " — build_port_groups should have rejected it."
                          << std::endl;
            }
            int ctx = 0;
            auto args = spawn_args::build_llama_args(g, ps, ctx);
            spawn_detach::spawn_detached(g_env.llama_server_bin, args, log);
            std::cout << "[Configure] LLAMA :" << port << " ctx=" << ctx
                      << (g.flash_attn ? " flash_attn+kv_q8" : "")
                      << " x" << g.names.size()
                      << " [" << spawn_detach::join_names(g.names) << "]"
                      << (g.draft_model.empty() ? ""
                          : " spec=" + g.draft_model
                            + (g.draft_max > 0 ? "/" + std::to_string(g.draft_max) : ""))
                      << "\n";
        }
    }
}
