#include "path_expand.h"
#include "stack_defaults_gen.h"

#include <cstdlib>

namespace coordinator_config {

namespace {

const char* kEnvKey = "MATRIX_MODEL_DIR";
// Default model roots that bundled configs and the UI's static models.json may
// name: the legacy macOS dir and the Linux/FHS default. Either is rewritten to
// the host's MATRIX_MODEL_DIR so the same config launches on both platforms.
const std::string kPortablePrefixes[] = {
    std::string(stack_defaults::kModelDirDarwin) + "/",
    std::string(stack_defaults::kModelDirLinux) + "/",
};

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
#ifdef __APPLE__
    return stack_defaults::kModelDirDarwin;
#else
    return stack_defaults::kModelDirLinux;
#endif
}

std::string expand_model_path(const std::string& path) {
    // Unset env falls back to the per-OS default rather than skipping the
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
    for (const auto& prefix : kPortablePrefixes) {
        if (model_dir != strip_trailing_slash(prefix) && out.rfind(prefix, 0) == 0) {
            out = model_dir + "/" + out.substr(prefix.size());
            break;
        }
    }
    return out;
}

}  // namespace coordinator_config
