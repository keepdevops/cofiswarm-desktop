#include "proxy_models_scan.h"
#include "proxy_models_scan_impl.h"
#include "matrix_env.h"

#include <algorithm>
#include <dirent.h>
#include <string>
#include <vector>
#include <sys/stat.h>
#include <unistd.h>

namespace {

// A HuggingFace directory (config.json + weights) is readable by BOTH the MLX
// and vLLM backends, so the scan used to advertise every one of them twice —
// and on each host one of the two can never start. The entry that cannot run
// is not merely noise: a UI picking a model by path takes the FIRST match,
// posts that backend, and /api/configure tears down a working engine to spawn
// one that never comes up — a reconfigure loop that kills the swarm.
//
// So each directory is listed ONCE, with the backend that runs it here: MLX on
// Apple Silicon (Metal + arm64), native vLLM everywhere else (it is Linux/CUDA;
// macOS reaches vLLM only through the separate docker-vllm backend, whose
// entries come from proxy_append_docker_models, not from this scan).
// Compile-time, not runtime: neither runtime exists on the other platform.
constexpr const char* hf_dir_backend() {
#if defined(__APPLE__) && defined(__aarch64__)
    return "mlx";
#else
    return "vllm";
#endif
}

// depth = how many levels of plain (non-model) directories to descend, e.g.
// root/medium/x.gguf needs 1 and root/MLX/MLX/<hf-dir> needs 2.
void scan_dir(const std::string& dir, json& result, int depth) {
    DIR* d = opendir(dir.c_str());
    if (!d) return;
    std::vector<std::string> entries;
    for (struct dirent* e; (e = readdir(d)) != nullptr;) {
        std::string n = e->d_name;
        if (n != "." && n != "..") entries.push_back(n);
    }
    closedir(d);
    std::sort(entries.begin(), entries.end());
    for (const auto& name : entries) {
        std::string p = dir + "/" + name;
        if (models_scan_impl::is_gguf_name(name)) {
            off_t sz = models_scan_impl::gguf_size(p);
            if (sz < 0) continue;
            result.push_back({{"name", name.substr(0, name.size()-5)},
                              {"path", p}, {"backend", "llama"}, {"size_bytes", sz}});
        } else {
            struct stat st{};
            if (stat(p.c_str(), &st) != 0 || !S_ISDIR(st.st_mode)) continue;
            // models/embed/ holds the RAG embedder, which cannot serve chat.
            if (name == "embed") continue;
            if (access((p + "/config.json").c_str(), F_OK) == 0) {
                if (!models_scan_impl::hf_dir_has_weights(p)) {
                    std::cerr << "⚠️  [scan] skipping model folder with no weights: " << p << std::endl;
                    continue;
                }
                result.push_back({{"name", name}, {"path", p}, {"backend", hf_dir_backend()},
                                  {"size_bytes", models_scan_impl::mlx_dir_size(p)}});
            } else if (depth > 0) {
                scan_dir(p, result, depth - 1);
            }
        }
    }
}

} // namespace

void proxy_append_docker_models(json& result) {
    FILE* fp = popen("docker model ls --format '{{.Name}}' 2>/dev/null", "r");
    if (!fp) return;
    char buf[512];
    while (fgets(buf, sizeof(buf), fp)) {
        std::string name = buf;
        while (!name.empty() && (name.back() == '\n' || name.back() == '\r' || name.back() == ' '))
            name.pop_back();
        if (name.empty() || name == "NAME") continue;
        result.push_back({{"name", name}, {"path", name}, {"backend", "docker"}});
    }
    pclose(fp);
}

json proxy_scan_models_dir(const std::string& root) {
    json result = json::array();
    scan_dir(root, result, 2);
    return result;
}

json proxy_scan_models_from_env() {
    return proxy_scan_models_dir(g_env.model_dir);
}
