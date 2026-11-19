#include "vllm_arch.h"

#include "json.hpp"

#include <cstdio>
#include <iostream>
#include <mutex>
#include <set>
#include <sstream>
#include <sys/wait.h>

namespace vllm_arch {

namespace {

// No double quotes, `$` or backticks: it is passed inside "..." to the shell.
const char* kProbe =
    "import json, torch; c = torch.cuda; "
    "print(json.dumps({'cap': list(c.get_device_capability(0)) if c.is_available() else None, "
    "'archs': c.get_arch_list(), 'cuda': torch.version.cuda}))";

std::mutex g_mu;
std::set<std::string> g_ok;  // interpreters whose build covered the card

std::string last_line(const std::string& s) {
    std::istringstream in(s);
    std::string line, last;
    while (std::getline(in, line))
        if (line.find_first_not_of(" \t\r") != std::string::npos) last = line;
    return last;
}

std::string shell_quote(const std::string& s) {
    std::string q = "'";
    for (char c : s) q += (c == '\'') ? std::string("'\\''") : std::string(1, c);
    return q + "'";
}

}  // namespace

bool covered(int major, int minor, const std::vector<std::string>& archs) {
    for (const auto& a : archs) {
        const auto us = a.find('_');
        if (us == std::string::npos) continue;
        const std::string kind = a.substr(0, us), num = a.substr(us + 1);
        if (num.size() < 2 || num.find_first_not_of("0123456789") != std::string::npos) continue;
        const int a_major = std::stoi(num.substr(0, num.size() - 1));
        const int a_minor = num.back() - '0';
        if (kind == "sm" && a_major == major && a_minor <= minor) return true;
        if (kind == "compute" && (a_major < major || (a_major == major && a_minor <= minor)))
            return true;
    }
    return false;
}

std::string problem(const std::string& python, const Runner& run) {
    if (python.empty())
        return "no matrix-vllm env found; install it with bash ccc_scripts/install-linux-vllm.sh, "
               "or set MATRIX_VLLM_PYTHON";
    std::string out;
    const int rc = run(python, out);
    if (rc < 0) {
        std::cerr << "❌ [vLLM arch] cannot run " << python << std::endl;
        return "cannot run the vLLM python " + python
            + "; check MATRIX_VLLM_PYTHON or the matrix-vllm env";
    }
    const std::string tail = last_line(out);
    if (rc != 0) {
        std::cerr << "❌ [vLLM arch] probe failed in " << python << " (rc=" << rc << "): "
                  << tail << std::endl;
        return "the vLLM python " + python + " could not report its GPU (rc="
            + std::to_string(rc) + ": " + (tail.empty() ? "no output" : tail) + ")";
    }
    nlohmann::json info;
    try {
        info = nlohmann::json::parse(tail);
    } catch (const std::exception& e) {
        std::cerr << "❌ [vLLM arch] probe in " << python << " printed no JSON: " << e.what() << std::endl;
        return "the vLLM python " + python + " gave an unreadable GPU report";
    }
    if (!info.is_object() || !info.contains("cap") || !info["cap"].is_array() || info["cap"].size() < 2)
        return "no CUDA device visible to " + python + "; vLLM needs an NVIDIA GPU and driver";
    const int major = info["cap"][0].get<int>(), minor = info["cap"][1].get<int>();
    std::vector<std::string> archs;
    if (info.contains("archs") && info["archs"].is_array())
        for (const auto& a : info["archs"]) if (a.is_string()) archs.push_back(a.get<std::string>());
    if (major < 8 || (major == 8 && minor < 9))
        std::cerr << "⚠️ [vLLM arch] compute capability " << major << "." << minor
                  << " is below 8.9: FP8 models run through slower weight-only kernels here; "
                     "prefer AWQ/GPTQ models" << std::endl;
    if (covered(major, minor, archs)) return "";

    std::string list;
    for (const auto& a : archs) list += (list.empty() ? "" : ", ") + a;
    const std::string cuda = info.contains("cuda") && info["cuda"].is_string()
        ? info["cuda"].get<std::string>() : "unknown";
    const std::string sm = "sm_" + std::to_string(major) + std::to_string(minor);
    const std::string need = major >= 10 ? " Blackwell (sm_100/sm_120) needs a CUDA 12.8+ build." : "";
    const std::string msg = "GPU " + sm + " (compute capability " + std::to_string(major) + "."
        + std::to_string(minor) + ") is not in the PyTorch build of " + python + " ("
        + (list.empty() ? "no architectures" : list) + "; CUDA " + cuda + ")." + need
        + " Reinstall the matrix-vllm env with a matching wheel: "
          "bash ccc_scripts/install-linux-vllm.sh --force";
    std::cerr << "❌ [vLLM arch] " << msg << std::endl;
    return msg;
}

std::string problem_cached(const std::string& python, const Runner& run) {
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_ok.count(python)) return "";
    }
    std::string p = problem(python, run);  // outside the lock: the probe takes seconds
    if (p.empty()) {
        std::lock_guard<std::mutex> lk(g_mu);
        g_ok.insert(python);
    }
    return p;
}

void reset_cache() {
    std::lock_guard<std::mutex> lk(g_mu);
    g_ok.clear();
}

std::string preflight(const std::string& python, const Runner& run, bool is_apple) {
    return is_apple ? "" : problem_cached(python, run);
}

int popen_runner(const std::string& python, std::string& out) {
    // `timeout` (coreutils) bounds a hung torch import; used where present.
    const std::string cmd = "$(command -v timeout >/dev/null 2>&1 && echo timeout 60) "
        + shell_quote(python) + " -c \"" + kProbe + "\" 2>&1";
    FILE* fp = popen(cmd.c_str(), "r");
    if (!fp) {
        std::cerr << "❌ [vLLM arch] popen failed: " << cmd << std::endl;
        return -1;
    }
    char buf[512];
    while (fgets(buf, sizeof buf, fp)) out += buf;
    const int status = pclose(fp);
    if (status == -1) {
        std::cerr << "❌ [vLLM arch] pclose failed for " << python << std::endl;
        return -1;
    }
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

}  // namespace vllm_arch
