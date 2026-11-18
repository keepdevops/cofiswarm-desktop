#include "gguf_kv_shape.h"
#include "proxy_validate_gguf_impl.h"

#include <cstring>
#include <fstream>
#include <map>

namespace {

using namespace gguf_impl;

// Tokenizer arrays sit in the header too and run to 150k+ entries, so the
// header can be tens of MB. The arch keys normally precede them; this caps the
// walk if they do not, rather than reading a whole model.
constexpr std::streamoff kMaxHeaderBytes = 64LL * 1024 * 1024;

bool read_u64(std::ifstream& f, uint64_t& v) {
    return static_cast<bool>(f.read(reinterpret_cast<char*>(&v), 8));
}

bool read_int(std::ifstream& f, uint32_t type, int64_t& out) {
    switch (type) {
        case TYPE_UINT8:  { uint8_t v;  if (!f.read(reinterpret_cast<char*>(&v), 1)) return false; out = v; return true; }
        case TYPE_INT8:   { int8_t v;   if (!f.read(reinterpret_cast<char*>(&v), 1)) return false; out = v; return true; }
        case TYPE_UINT16: { uint16_t v; if (!f.read(reinterpret_cast<char*>(&v), 2)) return false; out = v; return true; }
        case TYPE_INT16:  { int16_t v;  if (!f.read(reinterpret_cast<char*>(&v), 2)) return false; out = v; return true; }
        case TYPE_UINT32: { uint32_t v; if (!f.read(reinterpret_cast<char*>(&v), 4)) return false; out = v; return true; }
        case TYPE_INT32:  { int32_t v;  if (!f.read(reinterpret_cast<char*>(&v), 4)) return false; out = v; return true; }
        case TYPE_UINT64: { uint64_t v; if (!f.read(reinterpret_cast<char*>(&v), 8)) return false; out = static_cast<int64_t>(v); return true; }
        case TYPE_INT64:  { int64_t v;  if (!f.read(reinterpret_cast<char*>(&v), 8)) return false; out = v; return true; }
        default: return false;
    }
}

// Skip a value of any type. Unlike gguf_impl::skip_value this walks arrays of
// any length: stopping at 65536 elements would leave the stream mid-array.
bool skip_any(std::ifstream& f, uint32_t type) {
    if (type == TYPE_STRING) {
        uint64_t len = 0;
        if (!read_u64(f, len)) return false;
        f.ignore(static_cast<std::streamsize>(len));
        return f.good();
    }
    if (type == TYPE_ARRAY) {
        uint32_t elem = 0; uint64_t count = 0;
        if (!f.read(reinterpret_cast<char*>(&elem), 4) || !read_u64(f, count)) return false;
        if (const size_t sz = scalar_size(elem)) {
            f.ignore(static_cast<std::streamsize>(count * sz));
            return f.good();
        }
        for (uint64_t i = 0; i < count; ++i)
            if (!skip_any(f, elem) || f.tellg() > kMaxHeaderBytes) return false;
        return true;
    }
    const size_t sz = scalar_size(type);
    if (sz == 0) return false;
    f.ignore(static_cast<std::streamsize>(sz));
    return f.good();
}

// head_count_kv may be a per-layer array (mixed attention); the largest entry
// bounds the cache, which is what a budget needs.
bool read_int_or_max(std::ifstream& f, uint32_t type, int64_t& out) {
    if (type != TYPE_ARRAY) return read_int(f, type, out);
    uint32_t elem = 0; uint64_t count = 0;
    if (!f.read(reinterpret_cast<char*>(&elem), 4) || !read_u64(f, count)) return false;
    out = 0;
    for (uint64_t i = 0; i < count; ++i) {
        int64_t v = 0;
        if (!read_int(f, elem, v)) return false;
        if (v > out) out = v;
    }
    return true;
}

}  // namespace

GgufKvShape read_gguf_kv_shape(const std::string& path) {
    GgufKvShape s;
    std::ifstream f(path, std::ios::binary);
    if (!f.is_open()) { s.error = "cannot open " + path; return s; }
    char magic[4] = {};
    uint32_t version = 0;
    uint64_t n_tensors = 0, n_kv = 0;
    if (!f.read(magic, 4) || std::memcmp(magic, "GGUF", 4) != 0) { s.error = "not a GGUF file"; return s; }
    if (!f.read(reinterpret_cast<char*>(&version), 4) || version < 2) {
        s.error = "unsupported GGUF version " + std::to_string(version);
        return s;
    }
    if (!read_u64(f, n_tensors) || !read_u64(f, n_kv)) { s.error = "truncated GGUF header"; return s; }

    // Values are collected by key suffix, since the prefix is the architecture
    // name and general.architecture may come after some of them.
    std::map<std::string, int64_t> ints;
    int64_t embd = 0, heads = 0;
    for (uint64_t i = 0; i < n_kv; ++i) {
        if (f.tellg() > kMaxHeaderBytes) break;
        std::string key;
        uint32_t type = 0;
        if (!read_string(f, key, 65536) || !f.read(reinterpret_cast<char*>(&type), 4)) {
            s.error = "truncated metadata";
            return s;
        }
        const auto dot = key.find('.');
        const std::string suffix = dot == std::string::npos ? key : key.substr(dot + 1);
        if (key == "general.architecture" && type == TYPE_STRING) {
            if (!read_string(f, s.arch, 65536)) { s.error = "bad general.architecture"; return s; }
        } else if (suffix == "block_count" || suffix == "attention.head_count_kv"
                   || suffix == "attention.head_count" || suffix == "attention.key_length"
                   || suffix == "attention.value_length" || suffix == "embedding_length") {
            int64_t v = 0;
            if (!read_int_or_max(f, type, v)) { s.error = "bad value for " + key; return s; }
            if (key.rfind("general.", 0) != 0) ints[key] = v;
        } else if (!skip_any(f, type)) {
            s.error = "cannot skip " + key;
            return s;
        }
    }
    if (s.arch.empty()) { s.error = "no general.architecture"; return s; }

    auto get = [&](const char* suffix) -> int64_t {
        auto it = ints.find(s.arch + "." + suffix);
        return it == ints.end() ? 0 : it->second;
    };
    s.n_layer = get("block_count");
    heads = get("attention.head_count");
    embd = get("embedding_length");
    s.n_head_kv = get("attention.head_count_kv");
    if (s.n_head_kv <= 0) s.n_head_kv = heads;  // no GQA: every head has its own KV
    s.key_length = get("attention.key_length");
    if (s.key_length <= 0 && heads > 0) s.key_length = embd / heads;
    s.value_length = get("attention.value_length");
    if (s.value_length <= 0) s.value_length = s.key_length;

    if (s.n_layer <= 0 || s.n_head_kv <= 0 || s.key_length <= 0) {
        s.error = "missing KV geometry for arch '" + s.arch + "'";
        return s;
    }
    s.ok = true;
    return s;
}

double kv_cache_bytes_per_elem(const std::string& t) {
    // Block-quantized types store a scale per 32 elements: q8_0 is 34 bytes/32.
    if (t == "f32")  return 4.0;
    if (t == "f16" || t == "bf16") return 2.0;
    if (t == "q8_0") return 34.0 / 32.0;
    if (t == "q5_0") return 22.0 / 32.0;
    if (t == "q5_1") return 24.0 / 32.0;
    if (t == "q4_0") return 18.0 / 32.0;
    if (t == "q4_1") return 20.0 / 32.0;
    if (t == "iq4_nl") return 18.0 / 32.0;
    return 0.0;
}
