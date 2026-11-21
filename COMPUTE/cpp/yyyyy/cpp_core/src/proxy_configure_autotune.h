#pragma once
// POST /api/configure/autotune: propose context (and model) changes so the
// roster's memory band is low. Same grouping and budget as /api/configure/plan;
// nothing is spawned or written.

#include "proxy_configure.h"

#include <string>

ConfigureResult proxy_configure_autotune(const nlohmann::json& request_body,
                                         const std::string& project_root);
