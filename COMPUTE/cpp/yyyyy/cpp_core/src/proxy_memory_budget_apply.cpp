// Gathers the inputs for plan_memory_budget() from the machine and the roster,
// then writes the plan back into the port groups before anything is spawned.
// Every input it cannot read leaves that group as the roster asked, and says so.

#include "proxy_memory_budget_apply.h"
#include "proxy_memory_budget.h"
#include "gguf_kv_shape.h"
#include "gpu_budget.h"
#include "gpu_memory_limit.h"
#include "gpu_detect.h"
#include "proxy_cpu_pin.h"
#include "host_memory.h"
#include "proxy_models_scan_impl.h"
#include "proxy_vllm_budget_apply.h"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <sstream>
#include <string>
#include <sys/stat.h>

#if defined(__APPLE__)
#include <sys/sysctl.h>
#endif

namespace {

using namespace memory_budget;
constexpr double kGiB = 1024.0 * 1024.0 * 1024.0;
// vLLM runs on Linux/NVIDIA only. A plain constant, not #if, so the Linux path
// still compiles (and is type-checked) on a Mac build.
#if defined(__APPLE__)
constexpr bool kSizeVllm = false;
#else
constexpr bool kSizeVllm = true;
#endif

double file_bytes(const std::string& p) {
    struct stat st {};
    return (!p.empty() && ::stat(p.c_str(), &st) == 0 && S_ISREG(st.st_mode))
        ? static_cast<double>(st.st_size) : 0.0;
}

// Value following FLAG (or its short form) in extra_args; empty if absent.
std::string arg_value(const std::vector<std::string>& a, const char* flag, const char* alt) {
    for (size_t i = 0; i + 1 < a.size(); ++i)
        if (a[i] == flag || (alt && a[i] == alt)) return a[i + 1];
    return "";
}

// Bytes of KV cache per token of context, matching what spawn passes: the
// extra_args cache type, else q8_0 with flash-attn, else llama.cpp's f16.
double kv_bytes_per_token(const PortGroup& g, std::string& why) {
    const GgufKvShape s = read_gguf_kv_shape(g.model);
    if (!s.ok) { why = s.error; return 0; }
    const std::string dflt = g.flash_attn ? "q8_0" : "f16";
    std::string tk = arg_value(g.extra_args, "--cache-type-k", "-ctk");
    std::string tv = arg_value(g.extra_args, "--cache-type-v", "-ctv");
    if (tk.empty()) tk = dflt;
    if (tv.empty()) tv = dflt;
    const double bk = kv_cache_bytes_per_elem(tk), bv = kv_cache_bytes_per_elem(tv);
    if (bk <= 0 || bv <= 0) { why = "unknown cache type " + tk + "/" + tv; return 0; }
    const double per_layer_heads = static_cast<double>(s.n_layer * s.n_head_kv);
    return per_layer_heads * (s.key_length * bk + s.value_length * bv);
}

bool on_gpu(const PortGroup& g) {
    return g.gpu_layers > 0 && arg_value(g.extra_args, "--device", "-dev") != "none";
}

#if defined(__APPLE__)
std::string chip_name() {
    char buf[128] = {};
    size_t len = sizeof(buf) - 1;
    if (sysctlbyname("machdep.cpu.brand_string", buf, &len, nullptr, 0) != 0) return "unknown chip";
    return buf;
}
#endif

std::string gb1(double bytes) {
    std::ostringstream o;
    o.precision(1);
    o << std::fixed << bytes / kGiB;
    return o.str();
}

std::string short_model(const std::string& p) {
    const auto sl = p.rfind('/');
    return sl == std::string::npos ? p : p.substr(sl + 1);
}

}  // namespace

std::string proxy_apply_memory_budget(std::map<int, PortGroup>& pgs, bool log) {
    return proxy_apply_memory_budget_for(pgs, log, kSizeVllm);
}

std::string proxy_apply_memory_budget_for(std::map<int, PortGroup>& pgs, bool log, bool size_vllm) {
    const char* off = std::getenv("MATRIX_MEMORY_BUDGET");
    if (off && (std::string(off) == "off" || std::string(off) == "0")) {
        if (log) std::cout << "[Budget] MATRIX_MEMORY_BUDGET=off — roster context and cache used as-is\n";
        return "";
    }
#if defined(__APPLE__)
    // Unified memory: a CPU pin frees no memory, it only runs on the slower
    // device. Lift it before planning (and in the diff's re-plan, so the
    // running roster compares equal). Linux keeps it: there it guards VRAM.
    for (auto& [port, g] : pgs) {
        if (g.backend != "llama") continue;
        const int before = g.gpu_layers;
        if (cpu_pin::lift(g.extra_args, g.gpu_layers, gpu_detect::kAllLayers) && log)
            std::cout << "[Budget] :" << port << " --device none lifted (gpu_layers "
                      << before << " -> " << g.gpu_layers << "): unified memory, a CPU "
                      << "pin frees nothing here\n";
    }
#endif
    const json mem = host_memory_snapshot();
    const double ram_total = mem.value("ok", false) && mem["total_gb"].is_number()
        ? mem["total_gb"].get<double>() * kGiB : 0.0;
    // One rule for the GPU pool on every OS (gpu_budget.h); --print-gpu-budget
    // reports the same pool to the CLI's fit check.
    const VramPool gpu_pool = this_machine_vram_pool();

    std::map<std::string, Pool> pools;
    pools["ram"] = {ram_total, ram_total * kRamUsableRatio, 0};
#if defined(__APPLE__)
    // The Mac's GPU pool: Metal's working-set limit, a cap on host RAM (unified),
    // sized exactly like a discrete card's VRAM. Unknown -> everything stays in
    // "ram" at the fixed ratio, as before, and nothing is refused.
    if (gpu_pool.bytes > 0) {
        Pool p{gpu_pool.total_bytes, gpu_pool.bytes, 0};
        p.shares_host_ram = gpu_pool.shares_host_ram;
        pools["vram"] = p;
        if (log)
            std::cout << "[Budget] GPU limit " << gb1(gpu_pool.bytes) << " GB (" << gpu_pool.source << ") on "
                      << chip_name() << ", " << gb1(ram_total) << " GB unified\n";
    } else if (log) {
        std::cerr << "[Budget] GPU limit unknown — sizing against " << kRamUsableRatio
                  << " of RAM, no fit check\n";
    }
#else
    // Always present on Linux (0 with no GPU), as before. MATRIX_GPU_LIMIT_MB
    // replaces the card's total here too, so the override means one thing.
    pools["vram"] = {gpu_pool.total_bytes, gpu_pool.bytes, 0};
    if (log && gpu_pool.source == "env")
        std::cout << "[Budget] GPU limit " << gb1(gpu_pool.bytes) << " GB (env, MATRIX_GPU_LIMIT_MB)\n";
#endif

    std::vector<Group> groups;
    for (const auto& [port, g] : pgs) {
        if (g.backend == "mlx") {  // Metal on a Mac: its weights sit in the GPU pool
            const double w = static_cast<double>(models_scan_impl::mlx_dir_size(g.model));
            (pools.count("vram") && pools["vram"].shares_host_ram ? pools["vram"] : pools["ram"])
                .reserved_bytes += w;
            continue;
        }
        if (g.backend == "vllm") continue;  // its slice is planned/reserved below
        if (g.backend != "llama") continue;  // docker engines live outside this host's budget
        Group b;
        b.port = port;
        // Same rule on both OSes. A Mac's pins were lifted above, so its llama
        // groups land in "vram" whenever the GPU limit is known.
        b.pool = on_gpu(g) && pools.count("vram") ? "vram" : "ram";
        b.slots = g.parallel > 0 ? g.parallel : static_cast<int>(g.names.size());
        b.requested_ctx = std::min(g.context * b.slots, g.ctx_cap);
        std::string draft = g.draft_model;
        if (draft.empty()) draft = arg_value(g.extra_args, "--spec-draft-model", "--model-draft");
        b.weight_bytes = file_bytes(g.model) + file_bytes(draft);
        if (b.pool == "vram" && pools["vram"].shares_host_ram && g.gpu_layers < gpu_detect::kAllLayers) {
            // Mac partial offload: only the offloaded layers sit in Metal memory;
            // the rest are mmapped page cache. Counting the whole file would refuse
            // a roster the user deliberately split to fit.
            const GgufKvShape s = read_gguf_kv_shape(g.model);
            const double model = file_bytes(g.model);
            b.weight_bytes = gpu_resident_bytes(model, g.gpu_layers, s.ok ? static_cast<int>(s.n_layer) : 0)
                + file_bytes(draft);
            if (log)
                std::cout << "[Budget] :" << port << " partial offload " << g.gpu_layers << "/"
                          << (s.ok ? std::to_string(s.n_layer) : std::string("?")) << " layers — "
                          << gb1(b.weight_bytes) << " GB of " << gb1(model) << " GB on the GPU\n";
        }
        std::string why;
        b.kv_bytes_per_token = kv_bytes_per_token(g, why);
        if (b.kv_bytes_per_token <= 0 && log)
            std::cerr << "[Budget] :" << port << " cannot read KV geometry (" << why
                      << ") — context left as the roster asks\n";
        const std::string fixed = arg_value(g.extra_args, "--cache-ram", "-cram");
        if (!fixed.empty()) b.fixed_cache_ram_mib = std::max(0, std::atoi(fixed.c_str()));
        groups.push_back(b);
    }
    // vLLM claims its --gpu-memory-utilization slice up front. On Linux the slice
    // is sized from the card and the model (vllm_budget.h) and a roster that
    // cannot fit is refused here; elsewhere the roster's share is reserved as-is.
    // A refusal does not stop here: the llama groups are still budgeted, so the
    // diff's re-plan of the running roster compares like with like.
    std::string vllm_refusal;
    if (size_vllm) {
        vllm_refusal = proxy_apply_vllm_budget(pgs, pools["vram"].total_bytes, pools["vram"].reserved_bytes, log);
    } else if (pools.count("vram")) {
        for (const auto& [port, g] : pgs)
            if (g.backend == "vllm") pools["vram"].reserved_bytes += g.gpu_mem_util * pools["vram"].total_bytes;
    }
    const bool have_reserved = pools.count("vram") && pools["vram"].reserved_bytes > 0;
    if (groups.empty() && !have_reserved) return vllm_refusal;

    const Plan plan = plan_memory_budget(groups, pools);
    std::string refusal = vllm_refusal;
    const auto vp = plan.pools.find("vram");
    if (refusal.empty() && vp != plan.pools.end() && vp->second.weights_exceed && pools["vram"].shares_host_ram) {
        const Pool& v = pools["vram"];
        refusal = "GPU memory: model weights need " + gb1(vp->second.weights_bytes + v.reserved_bytes)
            + " GB but this Mac's GPU limit is " + gb1(v.usable_bytes) + " GB ("
            + gpu_memory_limit().source + "). Choose smaller models, run fewer distinct models, "
            "or set MATRIX_MEMORY_BUDGET=off to launch anyway.";
    }
    for (const auto& b : groups) {
        PortGroup& g = pgs[b.port];
        const Decision& d = plan.groups.at(b.port);
        if (d.shrunk) g.ctx_cap = d.ctx;  // spawn clamps -c to ctx_cap; the diff sees it
        g.cache_ram_mib = d.cache_ram_mib;
    }
    if (!log) return refusal;
    for (const auto& [name, s] : plan.pools) {
        if (!s.known) {
            std::cerr << "[Budget] pool " << name << ": total unknown — its groups are not sized\n";
            continue;
        }
        std::ostringstream o;
        o.precision(1);
        o << std::fixed << "[Budget] pool " << name << ": " << pools[name].total_bytes / kGiB
          << " GB total, " << s.usable_bytes / kGiB << " usable; weights+overhead "
          << s.weights_bytes / kGiB << ", KV " << s.kv_requested_bytes / kGiB << " requested -> "
          << s.kv_bytes / kGiB << " planned";
        std::cout << o.str() << "\n";
    }
    for (const auto& b : groups) {
        const PortGroup& g = pgs[b.port];
        const Decision& d = plan.groups.at(b.port);
        std::cout << "[Budget] :" << b.port << " " << short_model(g.model) << " (" << b.pool
                  << ", " << b.slots << " slots) ctx " << b.requested_ctx;
        if (d.shrunk) std::cout << " -> " << d.ctx;
        std::cout << ", prompt cache "
                  << (b.fixed_cache_ram_mib >= 0 ? std::to_string(b.fixed_cache_ram_mib) + " MiB (extra_args)"
                                                 : std::to_string(d.cache_ram_mib) + " MiB")
                  << " — " << d.note << "\n";
        if (d.shrunk)
            std::cerr << "[Budget] WARNING :" << b.port << " context reduced from "
                      << b.requested_ctx << " to " << d.ctx << " to fit machine memory\n";
    }
    return refusal;
}
