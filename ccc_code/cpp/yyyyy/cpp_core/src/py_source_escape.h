#pragma once
// Escape a string for a single-quoted Python literal. No Python headers:
// the prompt-cache codegen is compiled without an embedded interpreter.

#include <string>

inline std::string py_source_escape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (char c : s) {
        if      (c == '\\') out += "\\\\";
        else if (c == '\'') out += "\\'";
        else if (c == '\n') out += "\\n";
        else                out += c;
    }
    return out;
}
