#include "gpu_budget.h"
#include "proxy_memory_budget.h"

#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <sstream>

VramPool vram_pool_from(const GpuLimit& limit, double nvidia_bytes, bool apple) {
    VramPool p;
    if (apple) {
        if (limit.bytes <= 0) return p;
        p.bytes = p.total_bytes = limit.bytes;
        p.source = limit.source;
        p.shares_host_ram = true;
        return p;
    }
    // Only an explicit override counts off Apple: sysctl and Metal never resolve here.
    if (limit.bytes > 0 && limit.source == "env") {
        p.bytes = p.total_bytes = limit.bytes;
        p.source = "env";
        return p;
    }
    if (nvidia_bytes > 0) {
        p.total_bytes = nvidia_bytes;
        p.bytes = nvidia_bytes > memory_budget::kVramMarginBytes
            ? nvidia_bytes - memory_budget::kVramMarginBytes : 0;
        p.source = "nvidia";
    }
    return p;
}

double nvidia_vram_bytes() {
#if defined(__APPLE__)
    return 0;  // Apple GPUs share host RAM; see gpu_memory_limit()
#else
    // No nvidia-smi is the normal case on a CPU-only host: 0, no log.
    FILE* fp = popen("nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null", "r");
    if (!fp) {
        std::cerr << "[Budget] cannot run nvidia-smi (popen failed) — no VRAM pool\n";
        return 0;
    }
    double mib = 0;
    char buf[64];
    while (fgets(buf, sizeof(buf), fp)) mib += std::atof(buf);
    if (pclose(fp) != 0) return 0;
    return mib * 1024 * 1024;
#endif
}

VramPool this_machine_vram_pool() {
#if defined(__APPLE__)
    return vram_pool_from(gpu_memory_limit(), 0, true);
#else
    return vram_pool_from(gpu_memory_limit(), nvidia_vram_bytes(), false);
#endif
}

std::string gpu_budget_json() {
    const VramPool p = this_machine_vram_pool();
    std::ostringstream o;
    o.precision(17);
    o << "{\"gpu_bytes\":" << p.bytes << ",\"total_bytes\":" << p.total_bytes
      << ",\"source\":\"" << p.source << "\",\"shares_host_ram\":"
      << (p.shares_host_ram ? "true" : "false") << "}";
    return o.str();
}
