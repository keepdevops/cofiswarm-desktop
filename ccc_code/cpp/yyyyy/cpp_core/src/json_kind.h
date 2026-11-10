#pragma once
// The JSON type a request field must have, and how to name it in a refusal.
// Shared by the run-request parser and the configure agent check, so both
// say "'x' must be a whole number" the same way.

#include "json.hpp"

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
