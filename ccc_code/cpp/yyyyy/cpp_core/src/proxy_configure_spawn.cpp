#include "proxy_configure.h"
#include "proxy_configure_internal.h"
#include "proxy_configure_spawn_args.h"
#include "proxy_configure_spawn_detach.h"
#include "proxy_reap.h"
#include "matrix_env.h"
#include "httplib.h"
#include <iostream>
#include <map>
#include <thread>
#include <chrono>

void spawn_detached(const std::string& bin,
                    const std::vector<std::string>& args,
                    const std::string& log_path,
                    bool use_path_search)
{
    spawn_detach::spawn_detached(bin, args, log_path, use_path_search);
}

// Previous server of the same class must accept HTTP before the next weight
// load starts. A flat 5s pause under-waited large models and over-waited small
// ones. Cap so a dead port cannot stall configure forever.
static bool http_ready(int port) {
    httplib::Client cli("127.0.0.1", port);
    cli.set_connection_timeout(1);
    cli.set_read_timeout(1);
    if (auto r = cli.Get("/health"); r && r->status == 200) return true;
    if (auto r = cli.Get("/v1/models"); r && r->status == 200) return true;
    return false;
}

static void wait_for_previous(int port) {
    using clock = std::chrono::steady_clock;
    const auto deadline = clock::now() + std::chrono::seconds(90);
    std::cout << "[Configure] waiting for :" << port << " before the next server\n";
    while (clock::now() < deadline) {
        if (http_ready(port)) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(250));
    }
    std::cout << "[Configure] :" << port
              << " not ready after 90s; starting the next server\n";
}

void spawn_inference_servers(const std::map<int, PortGroup>& pgs,
                              const std::string& proj)
{
    int prev_llama = -1;
    int prev_hf = -1;
    for (const auto& [port, g] : pgs) {
        if (g.backend == "llama" && prev_llama > 0)
            wait_for_previous(prev_llama);
        else if ((g.backend == "mlx" || g.backend == "vllm") && prev_hf > 0)
            wait_for_previous(prev_hf);
        std::string log = proj + "/agent_logs/" + std::to_string(port) + ".log";
        std::string ps  = std::to_string(port);

        if (g.backend == "docker") {
            std::cout << "[Configure] DOCKER :" << port << " model=" << g.model
                      << " [" << spawn_detach::join_names(g.names) << "]\n";
        } else if (g.backend == "mlx") {
            auto mlx_args = proxy_reap::owner_marker_args(g_env.matrix_slots_dir);
            mlx_args.insert(mlx_args.end(),
                {"-m","mlx_lm","server","--model",g.model,"--port",ps,"--host","127.0.0.1"});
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
        if (g.backend == "mlx" || g.backend == "vllm") prev_hf = port;
        else if (g.backend != "docker" && g.backend != "docker-vllm") prev_llama = port;
    }
}
