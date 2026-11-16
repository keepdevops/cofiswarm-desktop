#pragma once
// Field types for PUT /api/presets/<name>. A mistyped field is refused with a
// 400 naming it, instead of being dropped while the preset saves anyway.

#include "json.hpp"

#include <string>

namespace preset_check {

// Empty when every optional field is absent or well-typed.
inline std::string type_error(const nlohmann::json& b) {
    if (b.contains("agents")) {
        const auto& a = b["agents"];
        bool ok = a.is_array();
        if (ok) for (const auto& n : a) ok = ok && n.is_string();
        if (!ok) return "'agents' must be a list of agent names";
    }
    if (b.contains("synthesizer") && !b["synthesizer"].is_string())
        return "'synthesizer' must be a string";
    if (b.contains("max_select") && !b["max_select"].is_number_integer())
        return "'max_select' must be an integer";
    return {};
}

} // namespace preset_check
