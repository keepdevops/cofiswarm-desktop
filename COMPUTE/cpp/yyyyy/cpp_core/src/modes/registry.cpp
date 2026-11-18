#include "mode.h"

#include <algorithm>
#include <iostream>
#include <mutex>
#include <vector>

namespace {

// Registry state. Insertion order is preserved so list() is stable across
// startups (the UI uses it to populate the mode dropdown).
std::vector<Mode>& registry() {
    static std::vector<Mode> r;
    return r;
}

// Guards the registry vector. Runtime register/unregister (dynamic custom graph
// modes) can race the HTTP thread pool's get()/list()/register() calls, so every
// access to the vector holds this. Lock order is ALWAYS registry_mutex before
// active_mutex (never the reverse) so the two never deadlock.
std::mutex& registry_mutex() {
    static std::mutex m;
    return m;
}

// Guards the active-mode name. Contention is trivial (rare writes, cheap reads)
// so a plain mutex is sufficient.
std::mutex& active_mutex() {
    static std::mutex m;
    return m;
}

std::string& active_name() {
    static std::string n;
    return n;
}

} // namespace

namespace modes {

void register_mode(const Mode& m) {
    std::lock_guard<std::mutex> lock(registry_mutex());
    for (const auto& existing : registry()) {
        if (existing.name == m.name) {
            std::cerr << "[coordinator] duplicate mode registration ignored: " << m.name << std::endl;
            return;
        }
    }
    registry().push_back(m);
    std::cout << "🧩 registered mode: " << m.name << " — " << m.description << std::endl;

    // First mode registered becomes the default active mode. Overridden later
    // by coordinator config's default_mode if present.
    std::lock_guard<std::mutex> alock(active_mutex());
    if (active_name().empty()) {
        active_name() = m.name;
    }
}

bool unregister(const std::string& name) {
    std::lock_guard<std::mutex> lock(registry_mutex());
    auto& r = registry();
    auto it = std::find_if(r.begin(), r.end(),
                           [&](const Mode& m) { return m.name == name; });
    if (it == r.end()) return false;
    r.erase(it);
    std::cout << "🧩 unregistered mode: " << name << std::endl;
    // Removing the active mode: fall back to the first remaining (or empty).
    std::lock_guard<std::mutex> alock(active_mutex());
    if (active_name() == name)
        active_name() = r.empty() ? std::string() : r.front().name;
    return true;
}

std::optional<Mode> get(const std::string& name) {
    std::lock_guard<std::mutex> lock(registry_mutex());
    for (const auto& m : registry()) {
        if (m.name == name) return m;  // copy — safe to retain across mutation
    }
    return std::nullopt;
}

std::vector<Mode> list() {
    std::lock_guard<std::mutex> lock(registry_mutex());
    return registry();
}

bool set_active(const std::string& name) {
    if (!get(name)) return false;
    std::lock_guard<std::mutex> lock(active_mutex());
    active_name() = name;
    return true;
}

std::string active() {
    std::lock_guard<std::mutex> lock(active_mutex());
    return active_name();
}

} // namespace modes
