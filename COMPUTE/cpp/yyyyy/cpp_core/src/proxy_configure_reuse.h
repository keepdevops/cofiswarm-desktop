#pragma once
// Can a running server be kept for a requested port-group? Pure; no I/O.
//
// Two groups with the same signature spawn byte-identical servers. The one
// field allowed to differ is --cache-ram: the memory budget splits the host RAM
// left after weights and KV equally across llama servers, so editing one group
// moves every group's share. Restarting every engine for that defeats the
// incremental configure. A running server whose prompt cache is no larger than
// its new share is kept (it just doesn't use the extra RAM until its next
// restart); a share that shrank still restarts it, so host RAM is never
// overcommitted.

#include "proxy_configure_internal.h"

#include <set>
#include <sstream>
#include <string>

// Everything that affects the spawned server command. with_cache_ram=false
// leaves out --cache-ram, which proxy_configure_can_keep compares separately.
inline std::string proxy_configure_group_sig(const PortGroup& g, bool with_cache_ram = true) {
    std::ostringstream s;
    s << g.backend << '|' << g.model << '|' << g.context << '|' << g.ctx_cap
      << '|' << g.parallel << '|' << g.gpu_layers << '|' << g.n_batch
      << '|' << (g.flash_attn ? 1 : 0) << '|' << g.draft_model << '|' << g.draft_max
      << '|' << static_cast<int>(g.gpu_mem_util * 100 + 0.5f) << '|';
    if (with_cache_ram) s << g.cache_ram_mib;
    s << '|';
    std::set<std::string> names(g.names.begin(), g.names.end());
    for (const auto& n : names) s << n << ',';
    s << '|';
    for (const auto& a : g.extra_args) s << a << ' ';
    return s.str();
}

// True when `have` (the running group, as the budget plans it) can stay up for
// `want`. -1 means "not set by the budget"; a change to or from -1 restarts.
inline bool proxy_configure_can_keep(const PortGroup& have, const PortGroup& want) {
    if (proxy_configure_group_sig(have, false) != proxy_configure_group_sig(want, false))
        return false;
    if (have.cache_ram_mib == want.cache_ram_mib) return true;
    return have.cache_ram_mib >= 0 && want.cache_ram_mib >= have.cache_ram_mib;
}
