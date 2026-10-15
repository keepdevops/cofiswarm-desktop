// expand_model_path: bundled configs and the UI's static models.json name models
// under the Linux default /opt/matrix/models/. On a host whose MATRIX_MODEL_DIR
// differs (macOS: /Users/Shared/llama/models) those paths must be rewritten, or
// the proxy's pre-flight rejects every config-default model and launch fails.

#include "config/path_expand.h"

#include <cassert>
#include <cstdlib>
#include <iostream>

using coordinator_config::expand_model_path;

int main() {
    const std::string mac = "/Users/Shared/llama/models";

    setenv("MATRIX_MODEL_DIR", mac.c_str(), 1);
    // Linux-default prefix → host model dir (GGUF file and MLX directory).
    assert(expand_model_path("/opt/matrix/models/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf")
           == mac + "/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf");
    assert(expand_model_path("/opt/matrix/models/MLX/MLX/Llama-3.2-1B-Instruct-4bit")
           == mac + "/MLX/MLX/Llama-3.2-1B-Instruct-4bit");
    // Legacy macOS prefix and tokens keep working.
    setenv("MATRIX_MODEL_DIR", "/data/models", 1);
    assert(expand_model_path("/Users/Shared/llama/models/small/a.gguf") == "/data/models/small/a.gguf");
    assert(expand_model_path("/opt/matrix/models/small/a.gguf") == "/data/models/small/a.gguf");
    assert(expand_model_path("${MATRIX_MODEL_DIR}/small/a.gguf") == "/data/models/small/a.gguf");
    // Prefix must match a whole path segment, not a lookalike directory.
    assert(expand_model_path("/opt/matrix/models-old/a.gguf") == "/opt/matrix/models-old/a.gguf");
    // Identity when the host dir IS the prefix (Linux default) or paths are elsewhere.
    setenv("MATRIX_MODEL_DIR", "/opt/matrix/models", 1);
    assert(expand_model_path("/opt/matrix/models/small/a.gguf") == "/opt/matrix/models/small/a.gguf");
    assert(expand_model_path("/srv/other/a.gguf") == "/srv/other/a.gguf");
    // Unset env → the same per-OS default the proxy's matrix_env uses. The launch
    // stack does not export MATRIX_MODEL_DIR, so this is the path that actually
    // runs; treating "unset" as "leave untouched" sent every /opt/matrix/models
    // path to pre-flight unchanged on macOS.
    unsetenv("MATRIX_MODEL_DIR");
    const std::string def = coordinator_config::platform_default_model_dir();
#ifdef __APPLE__
    assert(def == mac);
    assert(expand_model_path("/opt/matrix/models/small/a.gguf") == mac + "/small/a.gguf");
#else
    assert(def == "/opt/matrix/models");
    assert(expand_model_path("/opt/matrix/models/small/a.gguf") == "/opt/matrix/models/small/a.gguf");
#endif
    // Tokens resolve against the default too, instead of staying literal.
    assert(expand_model_path("${MATRIX_MODEL_DIR}/small/a.gguf") == def + "/small/a.gguf");

    std::cout << "test_path_expand: all assertions passed\n";
    return 0;
}
