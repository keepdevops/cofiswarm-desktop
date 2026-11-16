#pragma once
// The JSON type a request field must have, and how to name it in a refusal.
// Shared by the run-request parser and the configure agent check, so both
// say "'x' must be a whole number" the same way.

#include "json.hpp"

#include <climits>

namespace json_kind {

enum class Kind { String, Bool, Number, Integer, Object, Array };

inline bool ok(const nlohmann::json& v, Kind k) {
    switch (k) {
        case Kind::String:  return v.is_string();
        case Kind::Bool:    return v.is_boolean();
        case Kind::Number:  return v.is_number();
        case Kind::Integer: return v.is_number_integer();
        case Kind::Object:  return v.is_object();
        case Kind::Array:   return v.is_array();
    }
    return false;
}

// Compare a request integer before narrowing it: get<int>() on 4294967360
// returns 64, which once let max_tokens 2^32+64 through a [64,131072] check.
// An integer above INT64_MAX (stored unsigned) counts as above any bound.
inline bool in_range(const nlohmann::json& v, long long lo, long long hi) {
    if (!v.is_number_integer()) return false;
    if (v.is_number_unsigned() && v.get<unsigned long long>() > static_cast<unsigned long long>(LLONG_MAX))
        return false;
    const long long n = v.get<long long>();
    return n >= lo && n <= hi;
}

// The integer clamped into [lo, hi], compared in 64 bits so it never wraps.
// Callers check is_number_integer() first.
inline int clamped(const nlohmann::json& v, int lo, int hi) {
    if (v.is_number_unsigned() && v.get<unsigned long long>() > static_cast<unsigned long long>(LLONG_MAX))
        return hi;
    const long long n = v.get<long long>();
    return n < lo ? lo : n > hi ? hi : static_cast<int>(n);
}

inline const char* name(Kind k) {
    switch (k) {
        case Kind::String:  return "a string";
        case Kind::Bool:    return "true or false";
        case Kind::Number:  return "a number";
        case Kind::Integer: return "a whole number";
        case Kind::Object:  return "an object";
        case Kind::Array:   return "a list";
    }
    return "?";
}

} // namespace json_kind
