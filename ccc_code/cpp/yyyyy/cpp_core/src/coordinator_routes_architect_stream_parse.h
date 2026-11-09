#pragma once
#include "json.hpp"
#include <string>

using json = nlohmann::json;

namespace stream_parse {

struct StreamRequest {
    std::string user_prompt;
    std::string session_id;
    std::string parent_run_id;
    double temperature = 0.7;
    bool followup = false;
    double kv_pressure = 0.0;
    json context_policy = json::object();
    std::string error;  // why the body was refused; empty when it was read
};

// Each optional field the stream route or its RAG step reads, with the JSON type
// it must have. Absent or null takes the default. A wrong type used to throw
// mid-read, and the whole body then became the prompt.
enum class Kind { String, Bool, Number, Integer, Object, Array };

inline bool kind_ok(const json& v, Kind k) {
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

inline const char* kind_name(Kind k) {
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

inline std::string check_fields(const json& j) {
    static const std::pair<const char*, Kind> fields[] = {
        {"session_id", Kind::String}, {"parent_run_id", Kind::String},
        {"temperature", Kind::Number}, {"followup", Kind::Bool},
        {"quality_pass", Kind::Bool}, {"context_policy", Kind::Object},
        {"use_rag", Kind::Bool}, {"rag_top_k", Kind::Integer},
        {"rag_min_score", Kind::Number}, {"rag_rerank", Kind::Bool},
        {"rag_agents", Kind::Array}, {"rag_sources", Kind::Array},
        {"save_to_rag", Kind::Bool}, {"kv_pressure", Kind::Number},
    };
    for (const auto& [name, kind] : fields) {
        if (!j.contains(name) || j[name].is_null()) continue;
        if (!kind_ok(j[name], kind))
            return std::string("'") + name + "' must be " + kind_name(kind);
    }
    return "";
}

inline bool blank(const std::string& s) {
    return s.find_first_not_of(" \t\r\n\f\v") == std::string::npos;
}

inline StreamRequest parse(const std::string& body) {
    StreamRequest r;
    const json j = json::parse(body, nullptr, /*allow_exceptions=*/false);
    if (j.is_discarded()) { r.error = "request body is not valid JSON"; return r; }
    if (!j.is_object())   { r.error = "request body must be a JSON object"; return r; }
    if (!j.contains("prompt") || !j["prompt"].is_string() || blank(j["prompt"].get<std::string>())) {
        r.error = "'prompt' must be a non-empty string";
        return r;
    }
    if (std::string bad = check_fields(j); !bad.empty()) { r.error = bad; return r; }

    auto str = [&](const char* k) { return j.contains(k) && j[k].is_string() ? j[k].get<std::string>() : std::string(); };
    auto num = [&](const char* k, double d) { return j.contains(k) && j[k].is_number() ? j[k].get<double>() : d; };
    r.temperature = num("temperature", 0.7);
    if (!(r.temperature >= 0.0 && r.temperature <= 2.0)) {
        r.error = "'temperature' must be between 0 and 2";
        return r;
    }
    r.user_prompt   = j["prompt"].get<std::string>();
    r.session_id    = str("session_id");
    r.parent_run_id = str("parent_run_id");
    r.followup      = j.contains("followup") && j["followup"].is_boolean() && j["followup"].get<bool>();
    r.kv_pressure   = num("kv_pressure", 0.0);
    if (j.contains("context_policy") && j["context_policy"].is_object())
        r.context_policy = j["context_policy"];
    return r;
}

} // namespace stream_parse
