#include "host_memory.h"
#include "gpu_memory_limit.h"

#include <cmath>

#if defined(__APPLE__)
#include <mach/mach.h>
#include <sys/sysctl.h>
#elif defined(__linux__)
#include <cstdlib>
#include <fstream>
#include <string>
#endif

json host_memory_snapshot() {
    json out = {
        {"ok", false},
        {"source", "host"},
        {"total_gb", nullptr},
        {"used_gb", nullptr},
        {"free_gb", nullptr},
        {"gpu_limit_gb", nullptr},
        {"gpu_limit_source", "none"},
    };

    // The GPU's own ceiling (Apple: Metal's working-set limit) — what the proxy's
    // memory budget plans against. Filled before any early return below.
    const GpuLimit gpu = gpu_memory_limit();
    if (gpu.bytes > 0)
        out["gpu_limit_gb"] = std::round(gpu.bytes / (1024.0 * 1024.0 * 1024.0) * 10.0) / 10.0;
    out["gpu_limit_source"] = gpu.source;

#if defined(__APPLE__)
    uint64_t total_bytes = 0;
    size_t len = sizeof(total_bytes);
    if (sysctlbyname("hw.memsize", &total_bytes, &len, nullptr, 0) != 0 || total_bytes == 0)
        return out;

    mach_port_t host = mach_host_self();
    vm_size_t page_size = 0;
    if (host_page_size(host, &page_size) != KERN_SUCCESS || page_size == 0)
        return out;

    vm_statistics64_data_t vm{};
    mach_msg_type_number_t count = HOST_VM_INFO64_COUNT;
    if (host_statistics64(host, HOST_VM_INFO64,
                          reinterpret_cast<host_info64_t>(&vm), &count) != KERN_SUCCESS)
        return out;

    const double page = static_cast<double>(page_size);
    const double avail = (static_cast<double>(vm.free_count)
                          + static_cast<double>(vm.inactive_count)
                          + static_cast<double>(vm.speculative_count)) * page;
    const double total = static_cast<double>(total_bytes);
    const double used = std::max(0.0, total - avail);
    const double free = std::max(0.0, avail);

    auto to_gb = [](double bytes) {
        return std::round(bytes / (1024.0 * 1024.0 * 1024.0) * 10.0) / 10.0;
    };

    out["ok"] = true;
    out["total_gb"] = to_gb(total);
    out["used_gb"] = to_gb(used);
    out["free_gb"] = to_gb(free);
#elif defined(__linux__)
    // /proc/meminfo reports MemTotal and MemAvailable in kB.
    std::ifstream meminfo("/proc/meminfo");
    if (!meminfo) return out;
    long total_kb = 0, avail_kb = 0;
    std::string line;
    while (std::getline(meminfo, line)) {
        if (line.rfind("MemTotal:", 0) == 0)
            total_kb = std::strtol(line.c_str() + 9, nullptr, 10);
        else if (line.rfind("MemAvailable:", 0) == 0)
            avail_kb = std::strtol(line.c_str() + 13, nullptr, 10);
    }
    if (total_kb <= 0) return out;

    auto to_gb = [](double kb) {
        return std::round(kb / (1024.0 * 1024.0) * 10.0) / 10.0;
    };
    const double total = to_gb(static_cast<double>(total_kb));
    const double free = to_gb(static_cast<double>(avail_kb));

    out["ok"] = true;
    out["total_gb"] = total;
    out["used_gb"] = std::max(0.0, total - free);
    out["free_gb"] = std::max(0.0, free);
#endif

    return out;
}
