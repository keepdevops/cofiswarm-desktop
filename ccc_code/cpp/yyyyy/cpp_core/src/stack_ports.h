#pragma once
// Desktop stack ports. The numbers live here and only here on the C++ side.
// Matching helpers: orchestration/stack_ports.py, ccc_scripts/stack-ports.sh,
// ccc_scripts/bin/stack-ports.mjs, ccc_ui/src/api/stackPorts.js.
#include <cstdio>
#include <cstdlib>
#include <string>

namespace stack_ports {

constexpr int kUi = 3000;
constexpr int kProxy = 3002;
constexpr int kOrchestrate = 3003;
constexpr int kCoordinator = 8000;
constexpr int kRag = 8001;
constexpr int kFiles = 8002;
// First port the configure allocator assigns to llama-server and mode backends.
constexpr int kDynamicPortBase = 8080;

inline int from_env(const char* key, int fallback) {
    const char* v = std::getenv(key);
    if (!v || !v[0]) return fallback;
    char* end = nullptr;
    long n = std::strtol(v, &end, 10);
    if (end == v || *end || n <= 0 || n >= 65536) {
        std::fprintf(stderr, "stack_ports: %s=%s is not a port; using %d\n",
                     key, v, fallback);
        return fallback;
    }
    return static_cast<int>(n);
}

// `primary` wins when set. `alias` covers the older name (MLX_COORD_PORT).
inline int from_env_alias(const char* primary, const char* alias, int fallback) {
    const char* v = std::getenv(primary);
    if (v && v[0]) return from_env(primary, fallback);
    return from_env(alias, fallback);
}

inline int ui() { return from_env("MATRIX_UI_PORT", kUi); }
inline int proxy() { return from_env("MATRIX_PROXY_PORT", kProxy); }
inline int orchestrate() {
    return from_env_alias("ORCH_SIDECAR_PORT", "MLX_COORD_PORT", kOrchestrate);
}
inline int coordinator() { return from_env("MATRIX_COORDINATOR_PORT", kCoordinator); }
inline int rag() { return from_env("RAG_INGEST_PORT", kRag); }
inline int files() { return from_env("FILES_SIDECAR_PORT", kFiles); }

inline std::string loopback(int port, const char* path) {
    return "http://127.0.0.1:" + std::to_string(port) + (path ? path : "");
}

}  // namespace stack_ports
