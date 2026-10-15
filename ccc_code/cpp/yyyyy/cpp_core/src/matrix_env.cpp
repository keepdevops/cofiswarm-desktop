#include "config/path_expand.h"
#include "matrix_env.h"
#include <cstdlib>
#include <cstring>
#include <unistd.h>
#include <vector>
#include <string>

MatrixEnv g_env;

static std::string getenv_or(const char* key, std::string def) {
    const char* v = std::getenv(key);
    if (v && v[0]) return std::string(v);
    return def;
}

static std::string platform_default_llama_server() {
    // Same paths as ccc_scripts/llama-bin.sh and orchestration/llama_bin.py.
#ifdef __APPLE__
    return "/Users/Shared/llama/llama.cpp-master/build/bin/llama-server";
#else
    const char* prefix = std::getenv("MATRIX_PREFIX");
    std::string root = (prefix && prefix[0]) ? prefix : "/opt/matrix";
    return root + "/llama.cpp/build/bin/llama-server";
#endif
}

static bool file_exists(const std::string& p) {
    return access(p.c_str(), F_OK) == 0;
}

void matrix_env_init(const std::string& project_root) {
    // Model root shared with config/path_expand so rewriting and pre-flight agree.
    const char* def_model = coordinator_config::platform_default_model_dir();

    g_env.model_dir = getenv_or("MATRIX_MODEL_DIR", def_model);
    g_env.llama_server_bin = getenv_or("MATRIX_LLAMA_SERVER", platform_default_llama_server());
    g_env.active_config_path = getenv_or("MATRIX_ACTIVE_CONFIG", "/tmp/matrix-active-config.json");
    // Same default as cofiswarm-desktop, stack-ports.sh, and lifecycle/_owned.py.
    const char* home = std::getenv("HOME");
    const std::string slots_default = (home && home[0])
        ? std::string(home) + "/.matrix/slots"
        : "/tmp/matrix-slots";
    g_env.matrix_slots_dir = getenv_or("MATRIX_SLOTS_DIR", slots_default);

    std::string mlx_from_env = getenv_or("MATRIX_MLX_PYTHON", "");
    if (!mlx_from_env.empty()) {
        g_env.mlx_python = mlx_from_env;
    } else {
        // Search common conda roots for any env containing mlx_lm.
        // Priority: matrix-mlx > mlx-env > mlx across all known conda roots.
        std::string home = getenv_or("HOME", "/root");
        std::vector<std::string> roots = {
            home + "/miniforge3", home + "/mambaforge",
            home + "/miniconda3", home + "/anaconda3",
            "/opt/homebrew/Caskroom/miniforge/base", "/opt/conda",
        };
        std::vector<std::string> env_names = {"matrix-mlx", "mlx-env", "mlx"};
        bool found = false;
        for (const auto& root : roots) {
            for (const auto& env : env_names) {
                std::string p = root + "/envs/" + env + "/bin/python3";
                if (file_exists(p)) { g_env.mlx_python = p; found = true; break; }
            }
            if (found) break;
        }
        if (!found)
            g_env.mlx_python = getenv_or("PYTHON3", "/usr/bin/python3");
    }

    // vLLM python: prefer explicit env var, then conda env, then system python3
    std::string vllm_from_env = getenv_or("MATRIX_VLLM_PYTHON", "");
    if (!vllm_from_env.empty()) {
        g_env.vllm_python = vllm_from_env;
    } else {
        // Check common conda env locations
        std::vector<std::string> conda_roots = {
            getenv_or("HOME", "/root") + "/miniforge3/envs/matrix-vllm/bin/python3",
            getenv_or("HOME", "/root") + "/mambaforge/envs/matrix-vllm/bin/python3",
            getenv_or("HOME", "/root") + "/miniconda3/envs/matrix-vllm/bin/python3",
            getenv_or("HOME", "/root") + "/anaconda3/envs/matrix-vllm/bin/python3",
            "/opt/conda/envs/matrix-vllm/bin/python3",
        };
        bool found = false;
        for (const auto& p : conda_roots) {
            if (file_exists(p)) { g_env.vllm_python = p; found = true; break; }
        }
        if (!found)
            g_env.vllm_python = getenv_or("PYTHON3", "/usr/bin/python3");
    }

    g_env.proxy_port = stack_ports::proxy();
    g_env.coordinator_port = stack_ports::coordinator();
    g_env.python_coord_port = stack_ports::orchestrate();
}
