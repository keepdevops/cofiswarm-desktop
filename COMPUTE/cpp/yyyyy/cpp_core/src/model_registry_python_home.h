#pragma once
// Python-home resolution for the in-process MLX registry
// (model_registry_embed.cpp). Header-only so the two build paths
// (CMakeLists.txt, build_cpp_binaries.sh) need no new source entry.
//
// Distinct from mlx_env_prefix(): this one also honours an active
// CONDA_PREFIX and falls back to a named path rather than "".

#include <cstdlib>
#include <string>
#include <sys/stat.h>

namespace model_mem {

// Resolve the conda prefix holding libpython + mlx. MLX_ENV_PREFIX wins; then
// an active conda env; then the known env names, newest first. 'vllm-env' is
// the current control-plane name (environment.yml ships mlx-lm in its pip
// block on Apple Silicon); 'mlx-env' is the pre-rename name and is still
// honoured so an existing install keeps working. Returning a path that does
// not exist would surface as an opaque Py_Initialize crash, so check.
inline std::string resolve_registry_python_home() {
    const char* env = std::getenv("MLX_ENV_PREFIX");
    if (env && env[0]) return env;

    auto is_dir = [](const std::string& p) {
        struct stat st{};
        return !p.empty() && ::stat(p.c_str(), &st) == 0 && S_ISDIR(st.st_mode);
    };

    const char* conda = std::getenv("CONDA_PREFIX");
    if (conda && conda[0] && is_dir(std::string(conda) + "/lib")) return conda;

    const char* home = std::getenv("HOME");
    if (!home) return "";
    // vllm-env is the control plane and ships mlx-lm; the older names stay
    // so a pre-rename install still resolves.
    for (const char* name : {"vllm-env", "matrix-mlx", "mlx-env", "mlx"}) {
        std::string p = std::string(home) + "/miniforge3/envs/" + name;
        if (is_dir(p)) return p;
    }
    // Nothing found: keep the historical default so the error names a path.
    return std::string(home) + "/miniforge3/envs/vllm-env";
}

}  // namespace model_mem
