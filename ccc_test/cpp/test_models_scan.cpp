// proxy_scan_models_dir: every model is listed exactly once. A HuggingFace dir
// (config.json + weights) used to appear twice, as mlx AND vllm, and a picker
// keyed by path took whichever came first — on each host one of the two could
// never start.

#include "matrix_env.h"
#include "proxy_models_scan.h"

#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <map>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

MatrixEnv g_env;  // proxy_scan_models_from_env reads it; this test does not.

static void mkdirs(const std::string& p) {
    for (size_t i = 0; i <= p.size(); ++i) {
        if (i == p.size() || (p[i] == '/' && i > 0)) {
            mkdir(p.substr(0, i).c_str(), 0755);
        }
    }
}

static void write_file(const std::string& p, off_t size) {
    std::ofstream(p).close();
    if (truncate(p.c_str(), size) != 0) {
        std::perror(("truncate " + p).c_str());
        std::exit(1);
    }
}

int main() {
    char tmpl[] = "/tmp/test_models_scan.XXXXXX";
    const char* made = mkdtemp(tmpl);
    assert(made && "mkdtemp failed");
    const std::string root = made;

    mkdirs(root + "/small");
    write_file(root + "/small/a.gguf", 2 * 1024 * 1024);
    write_file(root + "/small/stub.gguf", 10);                     // < 1 MB: skipped
    mkdirs(root + "/MLX/MLX/hf-mlx");
    write_file(root + "/MLX/MLX/hf-mlx/config.json", 2);
    mkdirs(root + "/vllm/hf-vllm");
    write_file(root + "/vllm/hf-vllm/config.json", 2);
    mkdirs(root + "/a/b/c/too-deep");                               // beyond 2 levels
    write_file(root + "/a/b/c/too-deep/config.json", 2);

    const json models = proxy_scan_models_dir(root);

    std::map<std::string, int> seen;
    std::map<std::string, std::string> backend;
    for (const auto& m : models) {
        seen[m["path"].get<std::string>()]++;
        backend[m["path"].get<std::string>()] = m["backend"].get<std::string>();
    }
    for (const auto& [path, n] : seen) {
        if (n != 1) std::cerr << "listed " << n << "x: " << path << "\n";
        assert(n == 1);
    }

#if defined(__APPLE__) && defined(__aarch64__)
    const std::string hf = "mlx";
#else
    const std::string hf = "vllm";
#endif
    assert(seen.size() == 3);
    assert(backend.at(root + "/small/a.gguf") == "llama");
    assert(backend.at(root + "/MLX/MLX/hf-mlx") == hf);
    assert(backend.at(root + "/vllm/hf-vllm") == hf);
    assert(!seen.count(root + "/small/stub.gguf"));
    assert(!seen.count(root + "/a/b/c/too-deep"));

    // A missing root is an empty list, not a crash.
    assert(proxy_scan_models_dir(root + "/nope").empty());

    std::string cmd = "rm -rf '" + root + "'";
    if (std::system(cmd.c_str()) != 0) std::cerr << "warning: could not remove " << root << "\n";
    std::cout << "test_models_scan: all assertions passed\n";
    return 0;
}
