#pragma once

#include "json.hpp"

#include <string>

// Returns true when the requested agents describe the SAME swarm that is
// already live — same per-port {backend, model, roster} — AND the coordinator
// is currently answering /api/health. In that case handle_configure can skip
// the kill/respawn entirely (a same-pattern re-pick is a no-op).
//
// Returns false if anything differs, if no active config exists yet, or if the
// coordinator is not healthy (so a matching-but-dead config still reconfigures).
bool proxy_configure_unchanged(const nlohmann::json& agents,
                               const std::string& proj);
