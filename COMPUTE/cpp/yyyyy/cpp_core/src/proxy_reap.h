#pragma once
// Reap only the inference servers THIS proxy spawned.
//
// A blanket `pkill -f llama-server` also kills llama-servers this stack did not
// start — an embedding server, another tool's inference servers. Every server we
// spawn carries `--slot-save-path <MATRIX_SLOTS_DIR>` (build_llama_args); other
// launchers may use the same flag with their own directory, so the match must
// include OUR dir.

#include "stack_defaults_gen.h"

#include <cstdio>
#include <string>
#include <vector>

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

// Substitute {slots} with the escaped directory. The pattern itself lives in
// DATA/config/stack-defaults.json. `( |$)` ends the match at the directory.
inline std::string apply_slots(const char* pattern, const std::string& slots_dir) {
    const std::string token = "{slots}";
    std::string out(pattern ? pattern : "");
    const std::string escaped = ere_escape(slots_dir);
    bool found = false;
    for (std::size_t pos = 0; (pos = out.find(token, pos)) != std::string::npos; ) {
        out.replace(pos, token.size(), escaped);
        pos += escaped.size();
        found = true;
    }
    if (!found)
        std::fprintf(stderr, "proxy_reap: ownership pattern missing {slots}\n");
    return out;
}

inline std::string owned_llama_pattern(const std::string& slots_dir) {
    return apply_slots(stack_defaults::kOwnedLlama, slots_dir);
}

// signal 0 keeps the historical `pkill -f` (SIGTERM). Shutdown passes 9 so a
// llama-server cannot linger in a graceful exit while the next launch waits.
inline std::string owned_llama_reap_cmd(const std::string& slots_dir, int signal = 0) {
    std::string cmd = "pkill ";
    if (signal > 0) cmd += "-" + std::to_string(signal) + " ";
    cmd += "-f -- " + sh_single_quote(owned_llama_pattern(slots_dir)) + " 2>/dev/null";
    return cmd;
}

// mlx_lm.server and vLLM are Python servers whose argv takes no free-form flag
// to mark them with, but the interpreter does: `-X name=value` is accepted and
// ignored for an unknown name. Every Python server we spawn carries
// `-X matrix_owner=<MATRIX_SLOTS_DIR>`; an mlx_lm.server something else started,
// and a user's own mlx_lm conversion run, do not — `pkill -f mlx_lm.server` hit both.
inline std::vector<std::string> owner_marker_args(const std::string& slots_dir) {
    return {"-X", "matrix_owner=" + slots_dir};
}

inline std::string owner_marker_pattern(const std::string& slots_dir) {
    return apply_slots(stack_defaults::kOwnedMarker, slots_dir);
}

// module_ere empty → every marked server; else only `-m <module_ere>` ones.
inline std::string owned_python_reap_cmd(const std::string& slots_dir,
                                         const std::string& module_ere = "",
                                         int signal = 0) {
    std::string pattern = owner_marker_pattern(slots_dir);
    if (!module_ere.empty()) pattern += ".*-m " + module_ere + "( |$)";
    std::string cmd = "pkill ";
    if (signal > 0) cmd += "-" + std::to_string(signal) + " ";
    cmd += "-f -- " + sh_single_quote(pattern) + " 2>/dev/null";
    return cmd;
}

// Kill the LISTENER on each port, and only if it is one of ours. A bare
// `lsof -ti:P` also returns clients connected to P (the proxy's own health
// probes, the coordinator's agent connections), and a server on P that we did
// not spawn — another tool's, Docker's model runner — is not ours to kill.
inline std::string owned_port_kill_cmd(const std::vector<int>& ports,
                                       const std::string& slots_dir) {
    const std::string owned = owned_llama_pattern(slots_dir) + "|" + owner_marker_pattern(slots_dir);
    std::string cmd = "for p in";
    for (int p : ports) cmd += " " + std::to_string(p);
    cmd += "; do for pid in $(lsof -nP -t -iTCP:$p -sTCP:LISTEN 2>/dev/null); do "
           "if ps -o command= -p $pid | grep -Eq -- " + sh_single_quote(owned) + "; "
           "then kill -9 $pid; "
           "else echo \"[Configure] port $p held by pid $pid, not ours; leaving it\" >&2; "
           "fi; done; done";
    return cmd;
}

}  // namespace proxy_reap
