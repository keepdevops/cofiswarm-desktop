#include "path_expand.h"
#include "stack_defaults_gen.h"

#include <cstdlib>
#include <vector>

namespace coordinator_config {

namespace {

const char* kEnvKey = "MATRIX_MODEL_DIR";
// Roots a config may name that are rewritten to the host's MATRIX_MODEL_DIR:
// the current default plus the legacy ones (/opt/matrix/models, the old macOS
// /Users/Shared/llama/models), so configs written for any of them still launch.
std::vector<std::string> portable_prefixes() {
    std::vector<std::string> out{std::string(stack_defaults::kModelDir) + "/"};
    for (int i = 0; i < stack_defaults::kLegacyModelDirCount; ++i)
        out.push_back(std::string(stack_defaults::kLegacyModelDirs[i]) + "/");
    return out;
}

std::string strip_trailing_slash(std::string s) {
    while (s.size() > 1 && s.back() == '/') s.pop_back();
    return s;
}

bool replace_token(std::string& s, const std::string& token, const std::string& val) {
    auto pos = s.find(token);
    if (pos == std::string::npos) return false;
    s.replace(pos, token.size(), val);
    return true;
}

}  // namespace

const char* platform_default_model_dir() {
    return stack_defaults::kModelDir;
}

std::string expand_model_path(const std::string& path) {
    // Unset env falls back to the default root rather than skipping the
    // rewrite: nothing in the launch path exports MATRIX_MODEL_DIR, and the
    // proxy (matrix_env) already resolves models against this same default.
    const char* env = std::getenv(kEnvKey);
    std::string model_dir = strip_trailing_slash(
        (env && *env) ? env : platform_default_model_dir());
    std::string out = path;

    // 1. Token substitution. Do all occurrences (the typical case has one).
    while (replace_token(out, "${MATRIX_MODEL_DIR}", model_dir)) {}
    while (replace_token(out, "$MATRIX_MODEL_DIR", model_dir)) {}

    // 2. Default-root rewrite when env differs from that root. The prefixes end
    //    in '/', so a lookalike like /opt/matrix/models-old/ never matches.
    for (const auto& prefix : portable_prefixes()) {
        if (model_dir != strip_trailing_slash(prefix) && out.rfind(prefix, 0) == 0) {
            out = model_dir + "/" + out.substr(prefix.size());
            break;
        }
    }
    return out;
}

}  // namespace coordinator_config
