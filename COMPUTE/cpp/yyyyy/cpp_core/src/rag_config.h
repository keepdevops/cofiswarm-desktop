#pragma once
// Parses the optional `rag:` block from the coordinator's active JSON config,
// plus the RAG_DSN / RAG_EMBED_URL / RAG_INGEST_EMBEDDER env overrides. Mirrors
// orchestration/rag/store.py defaults and brewctl's embedder resolution.

#include "json.hpp"

#include <string>
#include <vector>

namespace rag {

struct Settings {
    bool enabled       = false;
    int  top_k         = 3;
    double min_score   = 1.0;   // cosine distance ceiling (1.0 = no filter)
    // RAG_INGEST_EMBEDDER, else rag.embedder, else platform_default_embedder().
    std::string embedder;
    std::string dsn;
    // URL of the ingest sidecar /embed endpoint; used for every embedder but hash.
    // Empty until settings_from_config fills it from RAG_EMBED_URL or RAG_INGEST_PORT.
    std::string embed_url;
    // When non-empty, retrieval is restricted to these source_paths (the user
    // picked specific indexed documents to scope the query to).
    std::vector<std::string> sources;
};

// `root` is the full coordinator config JSON (the same object loaded from
// matrix-active-config.json). Looks for a top-level "rag" object; missing
// values fall back to defaults. RAG_DSN env always overrides any dsn key.
Settings settings_from_config(const nlohmann::json& root);

// "mlx" on macOS (Apple Silicon only), "llama" elsewhere.
std::string platform_default_embedder();

} // namespace rag
