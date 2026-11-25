#pragma once

#include "json.hpp"
#include "cari_store/sessions_repo.h"

#include <string>

struct SessionContinuation {
    std::string prompt;
    bool continued = false;  // the session had a run to continue from
    nlohmann::json compaction = nlohmann::json::object();
};

std::string session_new_id(const std::string& prefix);

// The repository is injected (built once in coordinator_set_state_paths).
void session_load(nlohmann::json& sessions, const cari_store::SessionsRepo& repo);
void session_save(const nlohmann::json& sessions, const cari_store::SessionsRepo& repo);

SessionContinuation session_build_continuation(
    const nlohmann::json& sessions,
    const std::string& session_id,
    const std::string& followup,
    const nlohmann::json& context_policy);

void session_append_run(nlohmann::json& sessions,
                        const std::string& session_id,
                        const nlohmann::json& run);
