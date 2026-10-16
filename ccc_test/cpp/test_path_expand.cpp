// expand_model_path: configs name models under the default root
// /opt/cofiswarm-desktop/models/, or under a legacy one (/opt/matrix/models/,
// the old macOS /Users/Shared/llama/models/). On a host whose MATRIX_MODEL_DIR
// differs those paths must be rewritten, or the proxy's pre-flight rejects every
// config-default model and launch fails.

#include "config/path_expand.h"

#include <cassert>
#include <cstdlib>
#include <iostream>

using coordinator_config::expand_model_path;

int main() {
    const std::string def_root = "/opt/cofiswarm-desktop/models";

    setenv("MATRIX_MODEL_DIR", "/data/models", 1);
    // Default prefix → host model dir (GGUF file and MLX directory).
    assert(expand_model_path(def_root + "/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf")
           == "/data/models/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf");
    assert(expand_model_path(def_root + "/MLX/MLX/Llama-3.2-1B-Instruct-4bit")
           == "/data/models/MLX/MLX/Llama-3.2-1B-Instruct-4bit");
    // Legacy prefixes and tokens keep working.
    assert(expand_model_path("/opt/matrix/models/small/a.gguf") == "/data/models/small/a.gguf");
    assert(expand_model_path("/Users/Shared/llama/models/small/a.gguf") == "/data/models/small/a.gguf");
    assert(expand_model_path("${MATRIX_MODEL_DIR}/small/a.gguf") == "/data/models/small/a.gguf");
    assert(expand_model_path("$MATRIX_MODEL_DIR/small/a.gguf") == "/data/models/small/a.gguf");
    // Prefix must match a whole path segment, not a lookalike directory.
    assert(expand_model_path("/opt/matrix/models-old/a.gguf") == "/opt/matrix/models-old/a.gguf");
    assert(expand_model_path(def_root + "-old/a.gguf") == def_root + "-old/a.gguf");
    // Identity when the host dir IS the prefix, or the path is elsewhere.
    setenv("MATRIX_MODEL_DIR", def_root.c_str(), 1);
    assert(expand_model_path(def_root + "/small/a.gguf") == def_root + "/small/a.gguf");
    assert(expand_model_path("/srv/other/a.gguf") == "/srv/other/a.gguf");
    // A legacy-root host still gets the new default rewritten onto it.
    setenv("MATRIX_MODEL_DIR", "/opt/matrix/models", 1);
    assert(expand_model_path(def_root + "/small/a.gguf") == "/opt/matrix/models/small/a.gguf");
    // Unset env → the same default the proxy's matrix_env uses, on every OS. The
    // launch stack does not export MATRIX_MODEL_DIR, so this is the path that
    // actually runs; treating "unset" as "leave untouched" once sent every
    // legacy path to pre-flight unchanged.
    unsetenv("MATRIX_MODEL_DIR");
    const std::string def = coordinator_config::platform_default_model_dir();
    assert(def == def_root);
    assert(expand_model_path("/opt/matrix/models/small/a.gguf") == def_root + "/small/a.gguf");
    assert(expand_model_path("/Users/Shared/llama/models/small/a.gguf") == def_root + "/small/a.gguf");
    // Tokens resolve against the default too, instead of staying literal.
    assert(expand_model_path("${MATRIX_MODEL_DIR}/small/a.gguf") == def + "/small/a.gguf");

    std::cout << "test_path_expand: all assertions passed\n";
    return 0;
}
