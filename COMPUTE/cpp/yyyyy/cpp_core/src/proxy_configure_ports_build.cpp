#include "proxy_configure_ports.h"
#include "proxy_configure_ports_assign.h"
#include "config/path_expand.h"
#include "stack_ports.h"
#include "engine_port_pick.h"
#include "proxy_models_scan.h"
#include "proxy_catalog_resolve.h"
#include "matrix_env.h"
#include "httplib.h"
#include <sys/stat.h>

#include <cstdio>
#include <iostream>
#include <map>
#include <set>
#include <sys/socket.h>
#include <netinet/in.h>
#include <unistd.h>

// A listener is this stack's only when its parent is the proxy binary in
// g_env.bin_dir. A free port is fine (we will bind it). Any other holder is
// skipped and pick_port chooses a free one. The roster's port number is not
// enough on its own.
static std::string first_stdout_line(const std::string& cmd) {
    FILE* fp = popen(cmd.c_str(), "r");
    if (!fp) {
        std::cerr << "[Configure] popen failed: " << cmd << "\n";
        return {};
    }
    char buf[512];
    std::string out;
    if (fgets(buf, sizeof(buf), fp)) out = buf;
    pclose(fp);
    return out;
}

static bool proxy_owns_listener(int port) {
    if (g_env.bin_dir.empty()) {
        std::cerr << "[Configure] bin dir unset; listener on :" << port
                  << " is not treated as this proxy's\n";
        return false;
    }
    const std::string pid_s = first_stdout_line(
        "lsof -nP -t -iTCP:" + std::to_string(port) + " -sTCP:LISTEN 2>/dev/null");
    int pid = 0;
    if (std::sscanf(pid_s.c_str(), "%d", &pid) != 1 || pid <= 0) return false;
    const std::string ppid_s = first_stdout_line(
        "ps -o ppid= -p " + std::to_string(pid) + " 2>/dev/null");
    int ppid = 0;
    if (std::sscanf(ppid_s.c_str(), "%d", &ppid) != 1 || ppid <= 0) return false;
    const std::string cmd = first_stdout_line(
        "ps -o command= -p " + std::to_string(ppid) + " 2>/dev/null");
    const std::string proxy = g_env.bin_dir + "/proxy";
    return cmd.find(proxy) != std::string::npos;
}

// True only to confirm a proxy-owned listener is still the model we expect.
static bool listener_has_model(int port, const std::string& model) {
    const auto slash = model.rfind('/');
    const std::string base = slash == std::string::npos ? model : model.substr(slash + 1);
    if (base.empty()) return false;
    httplib::Client cli("127.0.0.1", port);
    cli.set_connection_timeout(1);
    cli.set_read_timeout(1);
    auto response = cli.Get("/v1/models");
    return response && response->status == 200
        && response->body.find(base) != std::string::npos;
}

PortBuildResult proxy_configure_build_port_groups(
    nlohmann::json agents,
    const std::map<std::string, int>& model_affinity) {
    PortBuildResult result;
    result.agents = std::move(agents);
    std::set<int> affinity_claimed;  // affinity ports already taken this build

    std::map<std::string, int> key_to_port;
    int next_port = stack_ports::kDynamicPortFirst;
    const std::set<int> named_ports = stack_ports::named_ports();
    std::set<int> fixed_ports;
    for (const auto& a : result.agents) {
        if (a.contains("port") && a["port"].is_number_integer()) {
            int p = a["port"].get<int>();
            if (p > 0) fixed_ports.insert(p);
        }
    }

    // Resolve model references against the GET /api/models catalogue.
    // JSON may store a catalogue name (no '/') or a recipe path. Tokens and
    // default/legacy root prefixes go through expand_model_path; a missing file is
    // looked up by name / unique family (Q5 recipe → sole Q4 on disk).
    nlohmann::json model_catalog;
    bool scanned = false;
    auto resolve_model = [&](const std::string& raw) -> std::string {
        std::string p = coordinator_config::expand_model_path(raw);
        struct stat st{};
        if (!p.empty() && p.find('/') != std::string::npos && stat(p.c_str(), &st) == 0)
            return p;
        if (!scanned) { model_catalog = proxy_scan_models_from_env(); scanned = true; }
        std::string hit = proxy_catalog_resolve(model_catalog, raw, p);
        if (!hit.empty()) {
            if (hit != p)
                std::cerr << "[Configure] catalogue bound '" << raw << "' -> " << hit << std::endl;
            return hit;
        }
        return p;
    };
    for (auto& a : result.agents) {
        if (a.contains("model") && a["model"].is_string())
            a["model"] = resolve_model(a["model"].get<std::string>());
        if (a.contains("draft_model") && a["draft_model"].is_string())
            a["draft_model"] = resolve_model(a["draft_model"].get<std::string>());
    }

    for (auto& a : result.agents) {
        if (a.value("coordinator", "") == "mlx") continue;

        // Fail loudly on a malformed agent instead of asserting deep inside
        // merge_group: operator[] on a missing key aborts the whole proxy
        // (SIGABRT), which drops :3002 and makes the coordinator unreachable
        // from the UI. name/model/context are required to spawn any server.
        auto reject = [&](const std::string& msg) {
            result.ok = false;
            result.status = 400;
            result.body = {{"error", msg}, {"agent", a.value("name", std::string("<unnamed>"))}};
            return result;
        };
        if (!a.contains("name") || !a["name"].is_string() || a["name"].get<std::string>().empty())
            return reject("Agent is missing a non-empty string 'name'.");
        // No room on this machine, not malformed input: 422, like the budget refusals.
        auto exhausted = [&]() {
            reject(engine_port_pick::rejected(engine_port_pick::exhausted_message(a.value("name", ""))));
            result.status = 422;
            return result;
        };
        if (!a.contains("model") || !a["model"].is_string() || a["model"].get<std::string>().empty())
            return reject("Agent '" + a["name"].get<std::string>() + "' is missing a non-empty string 'model'.");
        if (!a.contains("context") || !a["context"].is_number_integer())
            return reject("Agent '" + a["name"].get<std::string>()
                          + "' is missing an integer 'context' (KV/context window size).");

        std::string model = a["model"].get<std::string>();
        std::string sg    = a.value("server_group", "");
        // A present-but-wrong-typed backend is a config error, not an absent
        // field: treating `"backend": 7` as unset silently spawned whatever the
        // filename extension implied. Reject it rather than guess. (An absent
        // key is still fine — that is what the extension default is for.)
        for (const char* key : {"backend", "engine"}) {
            if (a.contains(key) && !a[key].is_string()) {
                std::string msg = "Agent '" + a["name"].get<std::string>() + "' has a '"
                                + key + "' that is not a string (got "
                                + std::string(a[key].type_name())
                                + "). Use one of: llama, mlx, vllm, docker, docker-vllm.";
                std::cerr << "[Configure] REJECTED: " << msg << std::endl;
                return reject(msg);
            }
        }
        auto str_field = [&a](const char* key) -> std::string {
            if (!a.contains(key) || !a[key].is_string()) return "";
            return a[key].get<std::string>();
        };
        // Implicit backend, when the agent names none. A .gguf is llama.cpp's
        // format; anything else used to fall through to "mlx" unconditionally.
        // That is wrong twice over: MLX is Apple-Silicon-only, and a vLLM model
        // is a HuggingFace DIRECTORY, so a roster posted without an explicit
        // backend silently reconfigured a running vLLM stack to MLX on a Linux
        // box — killing the live engine and then timing out on a server that
        // could never start. Look at what the path actually is instead.
        std::string bk = !str_field("backend").empty() ? str_field("backend")
                       : !str_field("engine").empty()  ? str_field("engine")
                       : std::string("");
        if (bk.empty()) {
            if (ports_assign::ends_with_gguf(model)) {
                bk = "llama";
            } else {
                struct stat mst{};
                const bool is_dir = stat(model.c_str(), &mst) == 0 && S_ISDIR(mst.st_mode);
                const bool hf_dir = is_dir
                    && access((model + "/config.json").c_str(), R_OK) == 0;
                if (hf_dir) {
                    bk = "vllm";   // HF safetensors layout — what vLLM consumes
                } else {
                    std::string msg = "Agent '" + a["name"].get<std::string>()
                        + "' has no 'backend' and its model is neither a .gguf file"
                          " nor a HuggingFace directory (no config.json): " + model
                        + ". Set backend explicitly to one of:"
                          " llama, mlx, vllm, docker, docker-vllm.";
                    std::cerr << "[Configure] REJECTED: " << msg << std::endl;
                    return reject(msg);
                }
            }
        }

        // Reject an unknown backend instead of letting it reach spawn.
        //
        // spawn_inference_servers dispatches on this string and its final else is
        // the llama branch, so an unrecognised id STARTS A LLAMA SERVER and looks
        // like it worked — while every explicit `backend == "llama"` test misses
        // it: the health probe takes the wrong branch, KV-pressure metrics go
        // unclassified, and the 5 s stagger between llama servers never applies.
        // The UI shipped "llamacpp" for months on exactly that silent path.
        //
        // 'mlx' is Apple-Silicon-only and is NOT accepted off Darwin. MLX has no
        // Linux build at all, but the spawn branch would still fire, launch a
        // python that cannot import mlx_lm, and fail opaquely minutes later at
        // the health probe. Rejecting here turns that into an HTTP 400 naming
        // the agent, in line with the unknown-backend case below.
        static const char* KNOWN_BACKENDS[] = {
            "llama", "vllm", "docker", "docker-vllm",
#ifdef __APPLE__
            "mlx",
#endif
            nullptr
        };
        static const char* VALID_LIST =
#ifdef __APPLE__
            "llama, mlx, vllm, docker, docker-vllm";
#else
            "llama, vllm, docker, docker-vllm";
#endif
        bool bk_known = false;
        for (int i = 0; KNOWN_BACKENDS[i]; ++i)
            if (bk == KNOWN_BACKENDS[i]) { bk_known = true; break; }
        if (!bk_known) {
            std::string msg = "Agent '" + a["name"].get<std::string>()
                            + "' has unknown backend '" + bk + "'."
                              " Valid: " + VALID_LIST + ".";
            if (bk == "llamacpp" || bk == "llama.cpp" || bk == "llama_cpp")
                msg += " Use 'llama' — that is llama.cpp's llama-server.";
            if (bk == "mlx")
                msg += " MLX is Apple-Silicon-only and has no Linux build;"
                       " use 'llama' (GGUF) or 'vllm' (safetensors) on this host.";
            std::cerr << "[Configure] REJECTED: " << msg << std::endl;
            return reject(msg);
        }
        int fixed_port = a.contains("port") ? a["port"].get<int>() : -1;
        if (fixed_port > 0 && named_ports.count(fixed_port))
            return reject(engine_port_pick::rejected(
                engine_port_pick::reserved_pin_message(a.value("name", ""), fixed_port)));
        std::string key = ports_assign::assign_key(bk, model, sg, fixed_port);

        // -1 = the dynamic range is used up (engine_port_pick.h); refused with 422.
        auto pick_port = [&] { return engine_port_pick::next_free(next_port, fixed_ports, named_ports); };

        if (!key_to_port.count(key)) {
            // Port affinity: reuse a port this proxy already serves, or a free
            // port recorded for this model. A listener whose parent is not
            // dist/bin/proxy is skipped. A roster pin is not enough.
            auto aff = model_affinity.find(bk + "|" + model);
            bool used_affinity = false;
            if (bk != "docker" && fixed_port <= 0 && aff != model_affinity.end()
                && !affinity_claimed.count(aff->second) && !fixed_ports.count(aff->second)
                && !named_ports.count(aff->second)
                && (ports_assign::is_port_available(aff->second)
                    || proxy_owns_listener(aff->second))) {
                key_to_port[key] = aff->second;
                affinity_claimed.insert(aff->second);
                fixed_ports.insert(aff->second);  // keep auto-assign away from it
                used_affinity = true;
                std::cerr << "[Configure] affinity kept :" << aff->second << "\n";
            }
            const bool pin_free = fixed_port > 0 && ports_assign::is_port_available(fixed_port);
            const bool pin_ours = fixed_port > 0 && proxy_owns_listener(fixed_port)
                && listener_has_model(fixed_port, model);
            if (used_affinity) {
                // handled
            } else if (bk == "docker") {
                key_to_port[key] = PROXY_CONFIGURE_DOCKER_PORT;
            } else if (pin_free || pin_ours) {
                key_to_port[key] = fixed_port;
                if (pin_ours)
                    std::cerr << "[Configure] keeping :" << fixed_port
                              << " (this proxy's server)\n";
            } else if (fixed_port > 0) {
                int alt = pick_port();
                if (alt < 0) return exhausted();
                std::cerr << "[Configure] port " << fixed_port
                          << " is not this proxy's listener; pick_port assigned :"
                          << alt << "\n";
                key_to_port[key] = alt;
            } else {
                int alt = pick_port();
                if (alt < 0) return exhausted();
                std::cerr << "[Configure] pick_port assigned :" << alt << "\n";
                key_to_port[key] = alt;
            }
        }

        int port = key_to_port[key];
        a["port"] = port;
        if (!ports_assign::merge_group(result.pgs[port], a, bk, model, port, result)) {
            std::cerr << "[Configure] REJECTED: " << result.body.dump() << std::endl;
            return result;
        }
    }

    result.ok = true;
    result.status = 200;
    return result;
}
