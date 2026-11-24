#pragma once
// libpq-backed retrieval client. Embeds the query via rag_embed and runs the
// same cosine-distance ANN query as orchestration/rag/store.py:97-105.
//
// All DB errors are logged via std::cerr and degrade to an empty result set —
// the coordinator must remain available when pgvector is unreachable.

#include "json.hpp"
#include "rag_config.h"

#include <string>
#include <vector>

namespace rag {

struct Hit {
    long long  id          = 0;
    std::string source_path;
    int         chunk_idx  = 0;
    std::string content;
    double      distance   = 0.0;
};

/// Run a retrieve against pgvector. Returns at most `top_k` hits ordered by
/// ascending cosine distance, filtered by `min_score` (distance <= min_score).
/// The database part takes at most rag_conn::kDbTimeout, a hung server included.
/// Returns an empty vector on any error (always logged) or when disabled; `failed`,
/// if given, tells an error from a search that matched nothing.
std::vector<Hit> retrieve(const Settings& s, const std::string& query, bool* failed = nullptr);

/// Upper bound on the recalled block put in front of a prompt.
constexpr size_t kContextBlockChars = 3000;

/// Format the hits as a Markdown context block to prepend to a prompt. Empty
/// when no hits. Used by dispatch when use_rag is true. The block, header included,
/// is at most max_chars bytes: whole hits are dropped from the end (logged), and a
/// first hit over the cap is truncated. kept, if given, gets the hits in the block.
std::string render_context_block(const std::vector<Hit>& hits, size_t max_chars = kContextBlockChars,
                                 size_t* kept = nullptr);

/// Build a pgvector literal "[a,b,...]" with 6-decimal precision, matching
/// orchestration/rag/store.py:_vec_literal. Exposed for unit tests.
std::string vec_literal(const std::vector<double>& v);

} // namespace rag
