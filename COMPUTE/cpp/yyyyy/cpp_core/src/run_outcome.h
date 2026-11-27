#pragma once
// The user's verdict on a run, kept in its history entry as
//   _outcome: { verdict: "up"|"down", source: "user"|"test", note: string|null, at: epoch ms }
// An absent _outcome is no verdict. The "_" prefix makes it bookkeeping
// (run_entry_keys.h), so it never reaches agent context or the memory store.
// Pure: no locks, no I/O.

#include "json.hpp"

#include <string>

namespace run_outcome {

inline constexpr const char* kKey = "_outcome";
inline constexpr size_t kMaxNote = 500;  // Unicode code points

inline size_t code_points(const std::string& utf8) {
    size_t n = 0;
    for (const char c : utf8) n += (static_cast<unsigned char>(c) & 0xC0) != 0x80;
    return n;
}

// Why `body` is not a vote, naming the field; empty when it is valid.
// A null verdict clears the vote and needs no source.
inline std::string check(const nlohmann::json& body) {
    if (!body.is_object()) return "request body must be a JSON object";
    const auto verdict = body.find("verdict");
    if (verdict == body.end() || !(verdict->is_null() || *verdict == "up" || *verdict == "down"))
        return "'verdict' is required and must be \"up\", \"down\" or null";
    const auto source = body.find("source");
    const bool no_source = source == body.end() || source->is_null();
    if (no_source ? !verdict->is_null() : !(*source == "user" || *source == "test"))
        return "'source' must be \"user\" or \"test\"";
    const auto note = body.find("note");
    if (note == body.end() || note->is_null()) return "";
    if (!note->is_string()) return "'note' must be a string";
    if (code_points(note->get_ref<const std::string&>()) > kMaxNote)
        return "'note' must be at most " + std::to_string(kMaxNote) + " characters";
    return "";
}

// The entry's verdict: "up", "down", or null (none, or not a valid one).
inline nlohmann::json verdict_of(const nlohmann::json& entry) {
    const auto outcome = entry.find(kKey);
    if (outcome == entry.end() || !outcome->is_object()) return nullptr;
    const auto v = outcome->find("verdict");
    if (v == outcome->end() || !(*v == "up" || *v == "down")) return nullptr;
    return *v;
}

// D10: whether a checked body is a test verdict that would replace or clear the
// user's. A clear without a source is the user's own.
inline bool overrides_user(const nlohmann::json& entry, const nlohmann::json& body) {
    const auto source = body.find("source");
    if (source == body.end() || *source != "test" || verdict_of(entry).is_null()) return false;
    const auto& outcome = entry.at(kKey);
    const auto by = outcome.find("source");
    return by != outcome.end() && *by == "user";
}

// Apply a checked body to a history entry; returns the verdict it replaced.
inline nlohmann::json apply(nlohmann::json& entry, const nlohmann::json& body, long long now_ms) {
    nlohmann::json previous = verdict_of(entry);
    if (body.at("verdict").is_null()) {
        entry.erase(kKey);
        return previous;
    }
    entry[kKey] = {{"verdict", body.at("verdict")},
                   {"source", body.at("source")},
                   {"note", body.contains("note") ? body["note"] : nlohmann::json(nullptr)},
                   {"at", now_ms}};
    return previous;
}

}  // namespace run_outcome
