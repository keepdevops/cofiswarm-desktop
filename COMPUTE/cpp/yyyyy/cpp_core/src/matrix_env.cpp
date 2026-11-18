#include "proxy_stores.h"
#include "config/path_expand.h"
#include "matrix_env.h"
#include "stack_defaults_gen.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <unistd.h>
#include <vector>

MatrixEnv g_env;

static std::string getenv_or(const char* key, std::string def) {
    const char* v = std::getenv(key);
    if (v && v[0]) return std::string(v);
    return def;
}

// Same layout on every OS: ${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/llama.cpp/...
static std::string platform_default_llama_server() {
    const char* prefix = std::getenv("MATRIX_PREFIX");
    std::string root = (prefix && prefix[0]) ? prefix : stack_defaults::kPrefix;
    return root + stack_defaults::kLlamaServerSuffix;
}

static bool file_exists(const std::string& p) {
    return access(p.c_str(), F_OK) == 0;
}

static std::string expand_root(const char* root, const std::string& home) {
    std::string path(root);
    if (path.size() >= 2 && path[0] == '~' && path[1] == '/') {
        if (home.empty()) {
            std::fprintf(stderr, "matrix_env: %s needs HOME\n", root);
            return "";
        }
        return home + path.substr(1);
    }
    return path;
}

// Root-major: every env name under the first root, then the next root.
static std::string find_conda_python(const std::string& home,
                                     const std::vector<std::string>& env_names) {
    for (int i = 0; i < stack_defaults::kMlxSearchRootCount; ++i) {
        std::string root = expand_root(stack_defaults::kMlxSearchRoots[i], home);
        if (root.empty()) continue;
        for (const auto& env : env_names) {
            std::string path = root + "/envs/" + env + "/bin/python3";
            if (file_exists(path)) return path;
        }
    }
    return "";
}

ProxyStores g_stores;

void matrix_env_init(const std::string& project_root) {
    // Model root shared with config/path_expand so rewriting and pre-flight agree.
    const char* def_model = coordinator_config::platform_default_model_dir();

    g_env.model_dir = getenv_or("MATRIX_MODEL_DIR", def_model);
    g_env.llama_server_bin = getenv_or("MATRIX_LLAMA_SERVER", platform_default_llama_server());
    g_env.active_config_path = getenv_or("MATRIX_ACTIVE_CONFIG", stack_defaults::kActiveConfig);
    g_stores = ProxyStores::for_project(project_root, g_env.active_config_path);
    const char* home_env = std::getenv("HOME");
    const std::string slots_default = (home_env && home_env[0])
        ? std::string(home_env) + "/" + stack_defaults::kSlotsHomeRelative
        : stack_defaults::kSlotsFallback;
    g_env.matrix_slots_dir = getenv_or("MATRIX_SLOTS_DIR", slots_default);

    const std::string home = getenv_or("HOME", "/root");
    std::string mlx_from_env = getenv_or("MATRIX_MLX_PYTHON", "");
    if (!mlx_from_env.empty()) {
        g_env.mlx_python = mlx_from_env;
    } else {
        // matrix-mlx > mlx-env > mlx, then vllm-env last. The control-plane
        // env carries mlx-lm on Apple Silicon, so it is a valid fallback, but
        // a dedicated MLX env must win. On Linux it has no mlx, which costs
        // nothing: MLX agents cannot run there either way.
        std::vector<std::string> env_names;
        for (int i = 0; i < stack_defaults::kMlxEnvNameCount; ++i)
            env_names.emplace_back(stack_defaults::kMlxEnvNames[i]);
        env_names.emplace_back("vllm-env");
        g_env.mlx_python = find_conda_python(home, env_names);
        if (g_env.mlx_python.empty())
            g_env.mlx_python = getenv_or("PYTHON3", "/usr/bin/python3");
    }

    std::string vllm_from_env = getenv_or("MATRIX_VLLM_PYTHON", "");
    if (!vllm_from_env.empty()) {
        g_env.vllm_python = vllm_from_env;
    } else {
        g_env.vllm_python = find_conda_python(home, {stack_defaults::kVllmEnvName});
        if (g_env.vllm_python.empty())
            g_env.vllm_python = getenv_or("PYTHON3", "/usr/bin/python3");
    }

    g_env.proxy_port = stack_ports::proxy();
    g_env.coordinator_port = stack_ports::coordinator();
    g_env.python_coord_port = stack_ports::orchestrate();
}
