#pragma once
// Make a JSON value serialisable: json::dump() throws on invalid UTF-8 (an answer
// cut mid-character), and one such run in the log would fail every later save.
// Pure: no locks, no I/O.

#include "json.hpp"
#include "utf8_sanitize.h"

#include <string>
#include <utility>
#include <vector>

namespace json_utf8 {

/** `s` with invalid bytes as U+FFFD; valid text is unchanged. */
inline std::string clean_text(const std::string& s) {
    return sanitize_invalid_utf8(s);
}

/** Clean every string and key. A cleaned key that is already taken gets another U+FFFD. */
inline void clean(nlohmann::json& j) {
    if (j.is_string()) {
        std::string text = clean_text(j.get_ref<const std::string&>());
        if (text != j.get_ref<const std::string&>()) j = std::move(text);
    } else if (j.is_array()) {
        for (auto& v : j) clean(v);
    } else if (j.is_object()) {
        std::vector<std::pair<std::string, std::string>> renames;
        for (auto it = j.begin(); it != j.end(); ++it) {
            clean(it.value());
            std::string key = clean_text(it.key());
            if (key != it.key()) renames.emplace_back(it.key(), std::move(key));
        }
        for (auto& [from, to] : renames) {
            while (j.contains(to)) to += "\xEF\xBF\xBD";
            nlohmann::json value = std::move(j[from]);
            j.erase(from);
            j[to] = std::move(value);
        }
    }
}

/** The same value, cleaned. */
inline nlohmann::json cleaned(nlohmann::json j) {
    clean(j);
    return j;
}

}  // namespace json_utf8
