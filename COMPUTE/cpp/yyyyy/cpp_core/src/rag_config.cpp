#include "rag_config.h"
#include "stack_ports.h"

#include <cstdlib>
#include <iostream>

namespace rag {

namespace {
constexpr const char* kDefaultDsn =
    "postgresql://matrix:matrix@127.0.0.1:5433/matrix_rag";

std::string env_or(const char* key, const std::string& fallback) {
    const char* v = std::getenv(key);
    return (v && *v) ? std::string(v) : fallback;
}

bool known_embedder(const std::string& e) {
    return e == "hash" || e == "mlx" || e == "bge" || e == "llama";
}
} // namespace

std::string platform_default_embedder() {
#ifdef __APPLE__
    return "mlx";    // Apple Silicon is the only macOS the stack runs on
#else
    return "llama";  // a llama.cpp embedding server; MLX does not exist here
#endif
}

Settings settings_from_config(const nlohmann::json& root) {
    Settings s;
    if (root.is_object() && root.contains("rag") && root["rag"].is_object()) {
        const auto& r = root["rag"];
        s.enabled   = r.value("enabled", false);
        s.top_k     = r.value("top_k", 3);
        s.min_score = r.value("min_score", 1.0);
        s.embedder  = r.value("embedder", std::string(""));
        s.dsn       = r.value("dsn", std::string(""));
        s.embed_url = r.value("embed_url", std::string(""));
    }
    // The same order as brewctl (lifecycle/_env.py _resolve_embedder) and the
    // sidecar's own --embedder: RAG_INGEST_EMBEDDER, then rag.embedder, then the
    // platform. Queries must be embedded like the indexed documents were, or
    // retrieval silently returns unrelated chunks; defaulting to hash here while
    // the sidecar indexed with mlx or llama did exactly that.
    s.embedder = env_or("RAG_INGEST_EMBEDDER", s.embedder);
    if (s.embedder.empty()) s.embedder = platform_default_embedder();
    if (!known_embedder(s.embedder)) {
        std::cerr << "❌ [rag] unknown embedder '" << s.embedder << "'; using '"
                  << platform_default_embedder() << "'" << std::endl;
        s.embedder = platform_default_embedder();
    }
    s.dsn       = env_or("RAG_DSN",       s.dsn.empty()       ? kDefaultDsn       : s.dsn);
    const std::string embed_fallback = stack_ports::loopback(stack_ports::rag(), "/embed");
    s.embed_url = env_or("RAG_EMBED_URL", s.embed_url.empty() ? embed_fallback    : s.embed_url);
    if (s.top_k < 1)  s.top_k = 1;
    if (s.top_k > 50) s.top_k = 50;
    return s;
}

} // namespace rag
