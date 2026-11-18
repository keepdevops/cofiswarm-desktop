#include "gpu_memory_limit.h"

#include <cerrno>
#include <cstdint>
#include <cstdlib>
#include <iostream>
#include <mutex>

#if defined(__APPLE__)
#include <dlfcn.h>
#include <sys/sysctl.h>
#endif

GpuLimit resolve_gpu_limit(const char* env_mb, long sysctl_mb, double metal_bytes) {
    constexpr double kMiB = 1024.0 * 1024.0;
    if (env_mb && *env_mb) {
        char* end = nullptr;
        errno = 0;
        const double mb = std::strtod(env_mb, &end);
        if (errno == 0 && end && *end == '\0' && mb > 0) return {mb * kMiB, "env"};
        std::cerr << "[GpuLimit] ignoring MATRIX_GPU_LIMIT_MB=" << env_mb
                  << " (not a positive number of MiB)\n";
    }
    if (sysctl_mb > 0) return {static_cast<double>(sysctl_mb) * kMiB, "sysctl"};
    if (metal_bytes > 0) return {metal_bytes, "metal"};
    return {};
}

#if defined(__APPLE__)
namespace {

// The proxy links no frameworks, so Metal and the Objective-C runtime are
// loaded at run time. Equivalent to:
//   [MTLCreateSystemDefaultDevice() recommendedMaxWorkingSetSize]
using CreateDeviceFn = void* (*)();
using SelRegisterFn = void* (*)(const char*);
using MsgSendU64Fn = uint64_t (*)(void*, void*);

double metal_probe() {
    void* objc = dlopen("/usr/lib/libobjc.A.dylib", RTLD_LAZY | RTLD_LOCAL);
    if (!objc) {
        std::cerr << "[GpuLimit] cannot load libobjc: " << dlerror() << "\n";
        return 0;
    }
    void* metal = dlopen("/System/Library/Frameworks/Metal.framework/Metal", RTLD_LAZY | RTLD_LOCAL);
    if (!metal) {
        std::cerr << "[GpuLimit] cannot load Metal.framework: " << dlerror() << "\n";
        return 0;
    }
    auto create = reinterpret_cast<CreateDeviceFn>(dlsym(metal, "MTLCreateSystemDefaultDevice"));
    auto sel_register = reinterpret_cast<SelRegisterFn>(dlsym(objc, "sel_registerName"));
    auto msg_send = reinterpret_cast<MsgSendU64Fn>(dlsym(objc, "objc_msgSend"));
    if (!create || !sel_register || !msg_send) {
        std::cerr << "[GpuLimit] Metal/objc symbols missing — GPU limit unknown\n";
        return 0;
    }
    void* device = create();
    if (!device) {
        std::cerr << "[GpuLimit] MTLCreateSystemDefaultDevice returned no device\n";
        return 0;
    }
    void* sel = sel_register("recommendedMaxWorkingSetSize");
    const uint64_t bytes = sel ? msg_send(device, sel) : 0;
    if (bytes == 0) std::cerr << "[GpuLimit] recommendedMaxWorkingSetSize read as 0\n";
    // The device is a process-lifetime singleton in Metal; it is not released.
    return static_cast<double>(bytes);
}

long wired_limit_mb() {
    int v = 0;  // iogpu.wired_limit_mb is an int; 0 = macOS default
    size_t len = sizeof(v);
    if (sysctlbyname("iogpu.wired_limit_mb", &v, &len, nullptr, 0) != 0) return 0;
    return v;
}

}  // namespace

double metal_recommended_working_set() { return metal_probe(); }
#else
double metal_recommended_working_set() { return 0; }
#endif

GpuLimit gpu_memory_limit() {
    static std::once_flag once;
    static GpuLimit cached;
    std::call_once(once, [] {
#if defined(__APPLE__)
        cached = resolve_gpu_limit(std::getenv("MATRIX_GPU_LIMIT_MB"), wired_limit_mb(),
                                   metal_recommended_working_set());
#else
        cached = resolve_gpu_limit(std::getenv("MATRIX_GPU_LIMIT_MB"), 0, 0);
#endif
    });
    return cached;
}
