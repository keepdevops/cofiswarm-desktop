#pragma once
#include "stack_ports.h"
#include <string>

/** Runtime paths and ports — set via environment variables (see scripts/matrix-env.sh, .env.example). */
struct MatrixEnv {
    std::string model_dir;
    std::string llama_server_bin;
    std::string active_config_path;
    /** Python interpreter for mlx_lm (full path). */
    std::string mlx_python;
    /** Python interpreter for vllm.entrypoints (full path). */
    std::string vllm_python;
    std::string matrix_slots_dir;
    /** Directory holding the native binaries (the proxy's own dir; dist/bin when
     *  shipped). Distinct from the project root, which holds runtime data. */
    std::string bin_dir;
    int proxy_port = stack_ports::kProxy;
    int coordinator_port = stack_ports::kCoordinator;
    int python_coord_port = stack_ports::kOrchestrate;
};

extern MatrixEnv g_env;

/** Call once at startup after project_root is known (directory containing swarm-config.json). */
void matrix_env_init(const std::string& project_root);
