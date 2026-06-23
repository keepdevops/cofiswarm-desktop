// zmq_topics.h — Sprint 60 ZMQ Subject→Observer topic schema.
//
// Single source of truth for the bus wire format, shared by the publisher
// seam (coordinator), the broker, and every observer. Wire layout is a
// 2-frame multipart message:
//
//     frame 0: topic   (ASCII, used as the SUB subscription prefix)
//     frame 1: payload  (UTF-8; token text for .token, JSON for the rest)
//
// Topic grammar:
//     agent.<name>.token   — one token batch from agent <name>
//     agent.<name>.done    — agent <name> finished (payload: JSON status)
//     agent.<name>.error   — agent <name> failed   (payload: JSON message)
//     run.<id>.final       — synthesized final answer for run <id>
//
// SUB prefix matching is byte-prefix, so "agent." subscribes to every agent
// frame and "agent.foreman." narrows to one agent. <name>/<id> are emitted
// verbatim; callers must keep them free of '.' to preserve the grammar (see
// sanitize()).
#pragma once

#include <cstdlib>
#include <string>

namespace matrix::zmqbus {

// ── Runtime toggles / endpoint resolution (shared by publisher + reducer) ─────
// Master switch for the bus path. Off → coordinator stays pure HTTP/SSE.
inline bool bus_enabled() {
    const char* e = std::getenv("MATRIX_ZMQ_BUS");
    return e && (e[0] == '1' || e[0] == 't' || e[0] == 'T');
}

inline std::string env_host() {
    const char* e = std::getenv("MATRIX_ZMQ_HOST");
    return (e && *e) ? std::string(e) : std::string("127.0.0.1");
}

inline int env_port(const char* var, int fallback) {
    const char* e = std::getenv(var);
    if (!e || !*e) return fallback;
    char* end = nullptr;
    long v = std::strtol(e, &end, 10);
    return (end != e && v >= 1 && v <= 65535) ? static_cast<int>(v) : fallback;
}

// Default broker endpoints. Workers PUB into XSUB; observers SUB from XPUB.
// Overridable via MATRIX_ZMQ_XSUB / MATRIX_ZMQ_XPUB.
inline constexpr int kDefaultXsubPort = 5560;  // frontend: producers connect
inline constexpr int kDefaultXpubPort = 5561;  // backend:  consumers connect

// Frame-0 prefixes / kinds.
inline constexpr const char* kAgentPrefix = "agent.";
inline constexpr const char* kRunPrefix   = "run.";

enum class AgentFrame { Token, Done, Error };

inline const char* agent_frame_suffix(AgentFrame f) {
    switch (f) {
        case AgentFrame::Token: return ".token";
        case AgentFrame::Done:  return ".done";
        case AgentFrame::Error: return ".error";
    }
    return ".token";  // unreachable; keeps the compiler quiet
}

// Replace any '.' (the topic delimiter) in an identifier so it cannot break
// the grammar. Empty input maps to "_" so a topic is never malformed.
inline std::string sanitize(const std::string& id) {
    if (id.empty()) return "_";
    std::string out = id;
    for (char& c : out) {
        if (c == '.' || c == ' ') c = '_';
    }
    return out;
}

// Inverse of the publisher mapping: given a frame-0 topic, recover the SSE
// event name the coordinator originally passed to write_event(). Observers use
// this to reconstruct byte-identical SSE frames. Must stay in lockstep with the
// builders below and zmq_event_publisher.cpp's topic_for().
//   *.token → "token"   *.done → "agent_done"   *.error → "error"
//   run.<id>.<event> → "<event>" (the sanitized leaf, e.g. "final")
inline std::string sse_event_for_topic(const std::string& topic) {
    auto ends_with = [&](const char* suf) {
        const std::string s(suf);
        return topic.size() >= s.size()
            && topic.compare(topic.size() - s.size(), s.size(), s) == 0;
    };
    if (ends_with(".token")) return "token";
    if (ends_with(".done"))  return "agent_done";
    if (ends_with(".error")) return "error";
    const auto pos = topic.rfind('.');
    return pos == std::string::npos ? topic : topic.substr(pos + 1);
}

// Topic builders — the only sanctioned way to mint a frame-0 string.
inline std::string agent_topic(const std::string& name, AgentFrame f) {
    return std::string(kAgentPrefix) + sanitize(name) + agent_frame_suffix(f);
}

inline std::string run_final_topic(const std::string& run_id) {
    return std::string(kRunPrefix) + sanitize(run_id) + ".final";
}

// Endpoint builders. Producers connect to XSUB; consumers to XPUB. The broker
// binds the wildcard form (bind_*), clients connect to a host (connect_*).
inline std::string bind_xsub(int port = kDefaultXsubPort) {
    return "tcp://*:" + std::to_string(port);
}
inline std::string bind_xpub(int port = kDefaultXpubPort) {
    return "tcp://*:" + std::to_string(port);
}
inline std::string connect_xsub(const std::string& host = "127.0.0.1",
                                int port = kDefaultXsubPort) {
    return "tcp://" + host + ":" + std::to_string(port);
}
inline std::string connect_xpub(const std::string& host = "127.0.0.1",
                                int port = kDefaultXpubPort) {
    return "tcp://" + host + ":" + std::to_string(port);
}

}  // namespace matrix::zmqbus
