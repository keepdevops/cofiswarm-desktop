#pragma once
// MLX conda prefix. MLX_ENV_PREFIX, else the env that owns MATRIX_MLX_PYTHON,
// else $HOME plus the prefix in DATA/config/stack-defaults.json.
#include "stack_defaults_gen.h"

#include <cstdio>
#include <cstdlib>
#include <string>

inline std::string mlx_env_prefix() {
    const char* env = std::getenv("MLX_ENV_PREFIX");
    if (env && env[0]) return env;

    const char* py = std::getenv("MATRIX_MLX_PYTHON");
    if (py && py[0]) {
        std::string bin(py);
        const auto slash = bin.rfind("/bin/");
        if (slash != std::string::npos) return bin.substr(0, slash);
        std::fprintf(stderr,
                     "mlx: MATRIX_MLX_PYTHON=%s has no /bin/; ignoring it\n", py);
    }

    const char* home = std::getenv("HOME");
    if (!home || !home[0]) {
        std::fprintf(stderr, "mlx: MLX_ENV_PREFIX unset and HOME is empty\n");
        return "";
    }
    return std::string(home) + "/" + stack_defaults::kMlxPrefixHomeRelative;
}
