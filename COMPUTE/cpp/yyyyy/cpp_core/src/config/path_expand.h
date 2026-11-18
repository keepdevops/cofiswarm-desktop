#pragma once

#include <string>

namespace coordinator_config {

// Expand a model/file path so configs are portable across machines.
//
// Two transformations, applied in order:
//  1. Substitute `${MATRIX_MODEL_DIR}` or `$MATRIX_MODEL_DIR` with the env value
//     (no-op if the env var is unset or empty).
//  2. If the path starts with a known model root — the default
//     `/opt/cofiswarm-desktop/models/` or a legacy one (`/opt/matrix/models/`,
//     the old macOS `/Users/Shared/llama/models/`) — rewrite that prefix to
//     `${MATRIX_MODEL_DIR}/`. Configs written for any layout launch unedited.
//
// Returns the path unchanged when no transformation applies.
//
// When MATRIX_MODEL_DIR is unset, platform_default_model_dir() stands in for it
// (the launch stack does not export it), so rewriting agrees with the proxy.
std::string expand_model_path(const std::string& path);

// Model root used when MATRIX_MODEL_DIR is unset: /opt/cofiswarm-desktop/models
// on every OS (DATA/config/stack-defaults.json). The single source for this
// default — matrix_env reads it too, so path rewriting and the proxy agree.
const char* platform_default_model_dir();

}  // namespace coordinator_config
