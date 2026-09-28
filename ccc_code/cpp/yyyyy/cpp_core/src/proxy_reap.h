#pragma once
// Reap only the llama-servers THIS proxy spawned.
//
// A blanket `pkill -f llama-server` also kills processes this repo does not own:
// the Go lineage's nomic embed server on :8090 (launchd com.cofiswarm.host-rag,
// RunAtLoad only, so it stays dead until next login) and the Go launcher's
// inference servers. Every server we spawn carries
// `--slot-save-path <MATRIX_SLOTS_DIR>` (build_llama_args); the Go launcher uses
// the same flag with its own directory, so the match must include OUR dir.

#include <string>

namespace proxy_reap {

// Escape POSIX ERE metacharacters (pkill -f matches an extended regex).
inline std::string ere_escape(const std::string& s) {
    static const std::string meta = R"(\.^$|?*+()[]{})";
    std::string out;
    for (char c : s) {
        if (meta.find(c) != std::string::npos) out += '\\';
        out += c;
    }
    return out;
}

// Wrap for /bin/sh: single quotes, with embedded ' written as '\''.
inline std::string sh_single_quote(const std::string& s) {
    std::string out = "'";
    for (char c : s) {
        if (c == '\'') out += "'\\''";
        else out += c;
    }
    return out + "'";
}

// `( |$)` ends the match at the directory, so /tmp/matrix-slots2 is not ours.
inline std::string owned_llama_reap_cmd(const std::string& slots_dir) {
    const std::string pattern =
        "llama-server.*--slot-save-path " + ere_escape(slots_dir) + "( |$)";
    return "pkill -f -- " + sh_single_quote(pattern) + " 2>/dev/null";
}

}  // namespace proxy_reap
