#pragma once
#include "agent_stream.h"
#include "json.hpp"
#include <string>

namespace agent_stream {
namespace sse {

/** Parse buffered SSE frames; sets `done` when [DONE] is seen. An engine error
 *  sent mid-stream (`data: {"error":…}`, which llama-server sends on an HTTP 200
 *  stream before closing it) also sets `done` and is copied to `error_payload`. */
void drain_frames(std::string& buf, OnChunk& on_chunk,
                  std::string& accumulated, bool& done,
                  std::string* error_payload = nullptr);

/** MS-72/#302: from a raw receiver `chunk`, record into `last_data` the last
 *  `data:` line whose value is a JSON object ('{' …). Skips `[DONE]` and any
 *  non-JSON line, so a trailing `data: [DONE]` frame can't clobber the
 *  timings/usage frame that precedes it (the original `rfind` did). Header-only
 *  so it is unit-testable. (Frames split across receiver chunks fall back to the
 *  char estimate — acceptable; servers emit frames atomically in practice.) */
inline void capture_last_json_data(const std::string& chunk, std::string& last_data) {
    size_t pos = 0;
    while (pos < chunk.size()) {
        const size_t e   = chunk.find('\n', pos);
        const size_t len = (e == std::string::npos ? chunk.size() : e) - pos;
        std::string line = chunk.substr(pos, len);
        while (!line.empty() && (line.back() == '\r' || line.back() == ' ')) line.pop_back();
        if (line.rfind("data:", 0) == 0) {                  // SSE data line
            size_t s = 5;
            while (s < line.size() && line[s] == ' ') ++s;   // skip "data: " spaces
            const std::string val = line.substr(s);
            if (!val.empty() && val.front() == '{') last_data = val;  // JSON only; skips [DONE]
        }
        pos = (e == std::string::npos) ? chunk.size() : e + 1;
    }
}

/** From a raw receiver `chunk`, record the last non-null choices[0].finish_reason
 *  ("stop", "length", …) into `reason`. The usage frame and [DONE] that follow
 *  carry none, so they leave it alone. */
inline void capture_finish_reason(const std::string& chunk, std::string& reason) {
    size_t pos = 0;  // walk every data line: the reason is rarely on the last one
    while (pos < chunk.size()) {
        const size_t e = chunk.find('\n', pos);
        std::string line = chunk.substr(pos, (e == std::string::npos ? chunk.size() : e) - pos);
        pos = (e == std::string::npos) ? chunk.size() : e + 1;
        if (line.rfind("data:", 0) != 0 || line.find("finish_reason") == std::string::npos) continue;
        const auto j = nlohmann::json::parse(line.substr(5), nullptr, /*allow_exceptions=*/false);
        if (!j.is_object() || !j.contains("choices") || !j["choices"].is_array()
            || j["choices"].empty() || !j["choices"][0].is_object()) continue;
        const auto& fr = j["choices"][0].value("finish_reason", nlohmann::json());
        if (fr.is_string()) reason = fr.get<std::string>();
    }
}

} // namespace sse
} // namespace agent_stream
