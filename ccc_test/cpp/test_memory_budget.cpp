// Memory budget: plan_memory_budget (pure) and read_gguf_kv_shape (GGUF header).

#include "gguf_kv_shape.h"
#include "proxy_cpu_pin.h"
#include "proxy_memory_budget.h"

#include <algorithm>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>
#include <unistd.h>

using namespace memory_budget;

static constexpr double GiB = 1024.0 * 1024 * 1024;
static constexpr double MiB = 1024.0 * 1024;

static Group grp(int port, const char* pool, double weights_gb, double kv_kib_per_tok,
                 int slots, int ctx) {
    Group g;
    g.port = port; g.pool = pool; g.weight_bytes = weights_gb * GiB;
    g.kv_bytes_per_token = kv_kib_per_tok * 1024; g.slots = slots; g.requested_ctx = ctx;
    return g;
}

static Pool ram(double total_gb) { return {total_gb * GiB, total_gb * GiB * kRamUsableRatio, 0}; }

static void test_fits_unchanged_and_cache_shared() {
    // 36 GB Mac, stock-like roster: everything fits, nothing shrinks.
    auto plan = plan_memory_budget(
        {grp(8084, "ram", 2.5, 128, 4, 8192), grp(8086, "ram", 4.7, 56, 4, 16384)},
        {{"ram", ram(36)}});
    for (int p : {8084, 8086}) assert(!plan.groups[p].shrunk);
    assert(plan.groups[8084].ctx == 8192 && plan.groups[8086].ctx == 16384);
    // Plenty of RAM left: each server gets llama.cpp's own 8192 MiB ceiling.
    assert(plan.groups[8084].cache_ram_mib == kMaxCacheRamMib);
}

static void test_over_budget_shrinks_by_one_factor() {
    // 16 GB host: 12.48 usable - (8 + 1 overhead) = 3.48 GB for 2 x 4 GB of KV.
    auto plan = plan_memory_budget(
        {grp(1, "ram", 4, 128, 4, 32768), grp(2, "ram", 4, 128, 4, 32768)},
        {{"ram", ram(16)}});
    const auto &a = plan.groups[1], &b = plan.groups[2];
    assert(a.shrunk && b.shrunk && a.ctx == b.ctx);
    assert(a.ctx % kCtxStep == 0 && a.ctx < 32768 && a.ctx >= 4 * kMinCtxPerSlot);
    assert(plan.pools["ram"].kv_bytes <= plan.pools["ram"].usable_bytes
                                         - plan.pools["ram"].weights_bytes + 1);
    assert(a.cache_ram_mib >= 0 && a.cache_ram_mib < 512);  // RAM nearly all claimed
}

static void test_weights_exceed_pool_floor() {
    auto plan = plan_memory_budget({grp(1, "ram", 20, 128, 2, 8192)}, {{"ram", ram(16)}});
    assert(plan.groups[1].ctx == 2 * kMinCtxPerSlot && plan.groups[1].shrunk);
    assert(plan.groups[1].cache_ram_mib == 0);
}

static void test_unknown_inputs_leave_roster_alone() {
    Group unknown_kv = grp(1, "ram", 4, 0, 4, 32768);
    auto plan = plan_memory_budget({unknown_kv, grp(2, "ram", 4, 128, 4, 32768)},
                                   {{"ram", ram(16)}});
    assert(plan.groups[1].ctx == 32768 && !plan.groups[1].shrunk);
    assert(plan.groups[2].shrunk);
    // Unknown pool total: nothing in it is sized.
    auto p2 = plan_memory_budget({grp(3, "vram", 4, 128, 4, 32768)},
                                 {{"ram", ram(16)}, {"vram", Pool{}}});
    assert(p2.groups[3].ctx == 32768 && !p2.pools["vram"].known);
}

static void test_fixed_cache_ram_is_kept_and_counted() {
    Group fixed = grp(1, "ram", 2, 32, 1, 2048);
    fixed.fixed_cache_ram_mib = 4096;
    auto plan = plan_memory_budget({fixed, grp(2, "ram", 2, 32, 1, 2048)}, {{"ram", ram(16)}});
    assert(plan.groups[1].cache_ram_mib == -1);   // extra_args value wins
    const double left = 16 * GiB * kRamUsableRatio - 2 * (2 * GiB + kServerOverheadBytes)
                      - 2 * 2048 * 32 * 1024.0 - 4096 * MiB;
    const int expect = std::min(kMaxCacheRamMib,
                                (static_cast<int>(left / MiB) / kCacheRamStepMib) * kCacheRamStepMib);
    assert(plan.groups[2].cache_ram_mib == expect);
}

static void test_vram_pool_sizes_kv_ram_pool_sizes_cache() {
    // 12 GB card holding a 7B; reserved slice from a vLLM engine shrinks it.
    Pool vram{12 * GiB, 11 * GiB, 4 * GiB};
    auto plan = plan_memory_budget({grp(1, "vram", 5, 56, 4, 65536)},
                                   {{"ram", ram(31)}, {"vram", vram}});
    assert(plan.groups[1].shrunk);  // 11 - 4 - 5.5 = 1.5 GB of KV < 3.5 GB asked
    assert(plan.pools["ram"].weights_bytes == 0);
    assert(plan.groups[1].cache_ram_mib == kMaxCacheRamMib);  // host RAM is free
}

static void test_cpu_pin_lift() {
    std::vector<std::string> args = {"--temp", "0.2", "--device", "none", "-dev", "none", "--x"};
    int layers = 0;
    assert(cpu_pin::is_pinned(args));
    assert(cpu_pin::lift(args, layers, 99));
    assert((args == std::vector<std::string>{"--temp", "0.2", "--x"}) && layers == 99);
    // Not pinned (or a real device named): untouched, gpu_layers too.
    std::vector<std::string> cuda = {"--device", "CUDA0"};
    int keep = 0;
    assert(!cpu_pin::lift(cuda, keep, 99) && keep == 0 && cuda.size() == 2);
    std::vector<std::string> dangling = {"--device"};
    assert(!cpu_pin::is_pinned(dangling));
}

// ── GGUF header ──────────────────────────────────────────────────────────────
static void put(std::ofstream& f, const void* p, size_t n) { f.write(static_cast<const char*>(p), n); }
static void put_str(std::ofstream& f, const std::string& s) {
    uint64_t n = s.size(); put(f, &n, 8); f.write(s.data(), s.size());
}
static void put_u32_kv(std::ofstream& f, const std::string& k, uint32_t v) {
    put_str(f, k); uint32_t t = 4; put(f, &t, 4); put(f, &v, 4);
}

static void test_gguf_reader(const std::string& path) {
    {
        std::ofstream f(path, std::ios::binary);
        f.write("GGUF", 4);
        uint32_t ver = 3; put(f, &ver, 4);
        uint64_t tensors = 0, kvs = 6; put(f, &tensors, 8); put(f, &kvs, 8);
        // A 70k-entry string array BEFORE the arch keys: a reader that stops
        // skipping at 65536 entries would lose its place here.
        put_str(f, "tokenizer.ggml.tokens");
        uint32_t arr = 9, str = 8; put(f, &arr, 4); put(f, &str, 4);
        uint64_t n = 70000; put(f, &n, 8);
        for (uint64_t i = 0; i < n; ++i) put_str(f, "t");
        put_str(f, "general.architecture"); put(f, &str, 4); put_str(f, "llama");
        put_u32_kv(f, "llama.block_count", 16);
        put_u32_kv(f, "llama.attention.head_count", 32);
        put_u32_kv(f, "llama.embedding_length", 2048);
        // Per-layer KV heads: the largest bounds the cache.
        put_str(f, "llama.attention.head_count_kv"); put(f, &arr, 4);
        uint32_t u32 = 4; put(f, &u32, 4); uint64_t layers = 3; put(f, &layers, 8);
        for (uint32_t h : {4u, 8u, 2u}) put(f, &h, 4);
    }
    const GgufKvShape s = read_gguf_kv_shape(path);
    if (!s.ok) std::cerr << "gguf: " << s.error << "\n";
    assert(s.ok && s.arch == "llama");
    assert(s.n_layer == 16 && s.n_head_kv == 8);
    assert(s.key_length == 64 && s.value_length == 64);   // embd / heads
    assert(s.elems_per_token() == 16 * 8 * 128);
    assert(!read_gguf_kv_shape(path + ".missing").ok);
    assert(kv_cache_bytes_per_elem("f16") == 2.0 && kv_cache_bytes_per_elem("q8_0") == 34.0 / 32);
    assert(kv_cache_bytes_per_elem("bogus") == 0.0);
}

int main() {
    test_fits_unchanged_and_cache_shared();
    test_over_budget_shrinks_by_one_factor();
    test_weights_exceed_pool_floor();
    test_unknown_inputs_leave_roster_alone();
    test_fixed_cache_ram_is_kept_and_counted();
    test_vram_pool_sizes_kv_ram_pool_sizes_cache();
    test_cpu_pin_lift();
    char tmpl[] = "/tmp/test_memory_budget.XXXXXX";
    const int fd = mkstemp(tmpl);
    assert(fd >= 0);
    close(fd);
    test_gguf_reader(tmpl);
    std::remove(tmpl);
    std::cout << "test_memory_budget: all assertions passed\n";
    return 0;
}
