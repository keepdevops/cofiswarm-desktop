#include "proxy_validate_vllm.h"
#include <cstdio>
#include <dirent.h>
#include <fstream>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

namespace {

// Free/total VRAM in MiB for GPU 0, or {-1,-1} when nvidia-smi is missing or
// unparseable (no NVIDIA GPU, driver not loaded, non-Linux, etc). A query
// failure is not itself an error — this guard only fires where VRAM can
// actually be measured; the spawn's own OOM remains the backstop everywhere
// else. Single-GPU only, matching this project's single-local-PC scope.
struct VramMiB { long free_mib; long total_mib; };

VramMiB query_free_vram_mib() {
    FILE* f = popen("nvidia-smi --query-gpu=memory.free,memory.total "
                     "--format=csv,noheader,nounits 2>/dev/null", "r");
    if (!f) return {-1, -1};
    long free_mib = -1, total_mib = -1;
    char line[128] = {0};
    if (fgets(line, sizeof(line), f))
        sscanf(line, "%ld, %ld", &free_mib, &total_mib);
    pclose(f);
    if (free_mib <= 0 || total_mib <= 0) return {-1, -1};
    return {free_mib, total_mib};
}

}  // namespace

static std::string dir_listing(const std::string& dir_path) {
    DIR* d = opendir(dir_path.c_str());
    if (!d) return "(unable to list)";
    std::string out;
    struct dirent* ent;
    int n = 0;
    while ((ent = readdir(d)) != nullptr && n < 8) {
        std::string name(ent->d_name);
        if (name == "." || name == "..") continue;
        if (!out.empty()) out += ", ";
        out += name;
        ++n;
    }
    closedir(d);
    return out.empty() ? "(empty)" : out;
}

static int scan_json_int(const std::string& text, const char* key) {
    std::string needle = std::string("\"") + key + "\"";
    auto pos = text.find(needle);
    if (pos == std::string::npos) return -1;
    pos = text.find(':', pos + needle.size());
    if (pos == std::string::npos) return -1;
    while (++pos < text.size() && (text[pos] == ' ' || text[pos] == '\t')) {}
    if (pos >= text.size() || text[pos] < '0' || text[pos] > '9') return -1;
    return std::stoi(text.substr(pos));
}

static bool ends_with_gguf_ext(const std::string& s) {
    return s.size() > 5 && s.compare(s.size() - 5, 5, ".gguf") == 0;
}

std::string validate_vllm_model(const std::string& model_path,
                                 const std::string& interpreter_path,
                                 int context_window,
                                 double gpu_mem_util) {
    if (interpreter_path.empty() || access(interpreter_path.c_str(), X_OK) != 0)
        return "vLLM Python interpreter not found or not executable: " + interpreter_path
             + "\n  Set MATRIX_VLLM_PYTHON to a conda env containing vllm"
               "\n  (e.g. ~/miniforge3/envs/matrix-vllm/bin/python3)";
    if (model_path.empty() || model_path[0] != '/')
        return "HuggingFace model IDs are not supported in air-gapped mode: " + model_path
             + "\n  Download the model first and set the path to its local directory"
             + "\n  (e.g. /Users/Shared/llama/models/"
             + model_path.substr(model_path.rfind('/') + 1) + ")";
    if (ends_with_gguf_ext(model_path))
        return "vLLM does not support GGUF files: " + model_path
             + "\n  vLLM requires HuggingFace-format safetensors weights."
               "\n  To use this model with llama-server, set backend to 'llama'.";
    struct stat st{};
    if (stat(model_path.c_str(), &st) != 0 || !S_ISDIR(st.st_mode))
        return "vLLM model directory not found: " + model_path;
    if (access((model_path + "/config.json").c_str(), R_OK) != 0)
        return "vLLM model missing required file 'config.json': " + model_path
             + "\n  Directory contents: " + dir_listing(model_path);
    bool has_weights =
        access((model_path + "/model.safetensors").c_str(), R_OK) == 0 ||
        access((model_path + "/model.safetensors.index.json").c_str(), R_OK) == 0 ||
        access((model_path + "/pytorch_model.bin").c_str(), R_OK) == 0 ||
        access((model_path + "/pytorch_model.bin.index.json").c_str(), R_OK) == 0;
    if (!has_weights)
        return "vLLM model missing weight file (model.safetensors or pytorch_model.bin): "
             + model_path + "\n  Directory contents: " + dir_listing(model_path);
    bool has_tokenizer =
        access((model_path + "/tokenizer.json").c_str(), R_OK) == 0 ||
        access((model_path + "/tokenizer.model").c_str(), R_OK) == 0;
    if (!has_tokenizer)
        return "vLLM model missing tokenizer (tokenizer.json or tokenizer.model): "
             + model_path + "\n  Directory contents: " + dir_listing(model_path);
    if (context_window > 0) {
        std::ifstream cfg(model_path + "/config.json");
        if (cfg.is_open()) {
            std::string cfg_text((std::istreambuf_iterator<char>(cfg)),
                                  std::istreambuf_iterator<char>());
            int max_pos = scan_json_int(cfg_text, "max_position_embeddings");
            if (max_pos > 0 && context_window > max_pos)
                return "Agent context " + std::to_string(context_window)
                     + " exceeds model's max_position_embeddings "
                     + std::to_string(max_pos) + ": " + model_path + "/config.json"
                     + "\n  Set 'context' to " + std::to_string(max_pos)
                     + " or lower to avoid vLLM startup OOM.";
        }
    }
    // vLLM's --gpu-memory-utilization is a fraction of TOTAL device memory, not
    // of whatever is currently free (CLAUDE.md: "vLLM claims its slice of
    // TOTAL VRAM up front"). A mixed roster — one agent overridden to vllm
    // while the rest stay llama.cpp — can request a gmu that simply does not
    // fit on top of what llama.cpp already holds; without this check that only
    // surfaces ~4 minutes later as a generic health-check timeout. Catch it at
    // request time instead.
    if (gpu_mem_util > 0.0) {
        VramMiB vram = query_free_vram_mib();
        if (vram.total_mib > 0) {
            const long required_mib = static_cast<long>(gpu_mem_util * vram.total_mib);
            // Headroom beyond vLLM's own target fraction for CUDA context and
            // driver overhead that gpu_memory_utilization does not account for.
            const long kOverheadMiB = 300;
            if (vram.free_mib < required_mib + kOverheadMiB) {
                char gmu_buf[16];
                snprintf(gmu_buf, sizeof(gmu_buf), "%.2f", gpu_mem_util);
                return "Not enough free VRAM for vLLM: needs ~" + std::to_string(required_mib)
                     + " MiB (gpu_memory_utilization " + gmu_buf + " of "
                     + std::to_string(vram.total_mib) + " MiB total) but only "
                     + std::to_string(vram.free_mib) + " MiB is free right now."
                     + "\n  Another engine (llama.cpp/vLLM/MLX) is likely still resident —"
                       " check `nvidia-smi`, free VRAM first, or lower this agent's"
                       " gpu_memory_utilization.";
            }
        }
    }
    return "";
}

std::string validate_docker_vllm_model(const std::string& model_id) {
    if (model_id.empty())
        return "docker-vllm agent requires a non-empty model field"
               "\n  (e.g. meta-llama/Llama-3.2-3B-Instruct)";
    static const char* DOCKER_PATHS[] = {
        "/usr/local/bin/docker", "/usr/bin/docker", "/opt/homebrew/bin/docker", nullptr
    };
    for (int i = 0; DOCKER_PATHS[i]; ++i) {
        if (access(DOCKER_PATHS[i], X_OK) == 0) return "";
    }
    return "docker binary not found. Install Docker Desktop or ensure docker is in PATH."
           "\n  Checked: /usr/local/bin/docker, /usr/bin/docker, /opt/homebrew/bin/docker";
}
