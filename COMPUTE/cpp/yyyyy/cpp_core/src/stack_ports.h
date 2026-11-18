#pragma once
// Desktop stack ports. Numbers, names, and aliases come from
// DATA/config/stack-defaults.json via stack_defaults_gen.h.
#include "stack_defaults_gen.h"

#include <cstdio>
#include <cstdlib>
#include <set>
#include <string>

namespace stack_ports {

constexpr int kUi = stack_defaults::kUi;
constexpr int kProxy = stack_defaults::kProxy;
constexpr int kOrchestrate = stack_defaults::kOrchestrate;
constexpr int kCoordinator = stack_defaults::kCoordinator;
constexpr int kRag = stack_defaults::kRag;
constexpr int kRagEmbed = stack_defaults::kRagEmbed;
// Engine ports the proxy auto-assigns: [first, last], minus named_ports().
constexpr int kDynamicPortFirst = stack_defaults::kDynamicPortFirst;
constexpr int kDynamicPortLast = stack_defaults::kDynamicPortLast;
constexpr int kDynamicPortBase = kDynamicPortFirst;  // an agent with no port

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

// `primary` wins when set. A non-empty alias covers the older name.
inline int from_env_alias(const char* primary, const char* alias, int fallback) {
    const char* v = std::getenv(primary);
    if (v && v[0]) return from_env(primary, fallback);
    if (alias && alias[0]) return from_env(alias, fallback);
    return fallback;
}

inline int ui() {
    return from_env_alias(stack_defaults::kNameUi, stack_defaults::kAliasUi, kUi);
}
inline int proxy() {
    return from_env_alias(stack_defaults::kNameProxy, stack_defaults::kAliasProxy, kProxy);
}
inline int orchestrate() {
    return from_env_alias(stack_defaults::kNameOrchestrate,
                          stack_defaults::kAliasOrchestrate, kOrchestrate);
}
inline int coordinator() {
    return from_env_alias(stack_defaults::kNameCoordinator,
                          stack_defaults::kAliasCoordinator, kCoordinator);
}
inline int rag() {
    return from_env_alias(stack_defaults::kNameRag, stack_defaults::kAliasRag, kRag);
}

inline int rag_embed() {
    return from_env_alias(stack_defaults::kNameRagEmbed, stack_defaults::kAliasRagEmbed, kRagEmbed);
}

// Every port a stack service binds, after env overrides. No engine may take one:
// the RAG embedding server (RAG_EMBED_PORT) sits inside the dynamic range.
inline std::set<int> named_ports() {
    return {ui(), proxy(), orchestrate(), coordinator(), rag(), rag_embed()};
}

inline std::string dynamic_range_text() {
    return std::to_string(kDynamicPortFirst) + "-" + std::to_string(kDynamicPortLast);
}

inline std::string loopback(int port, const char* path) {
    return "http://127.0.0.1:" + std::to_string(port) + (path ? path : "");
}

}  // namespace stack_ports
