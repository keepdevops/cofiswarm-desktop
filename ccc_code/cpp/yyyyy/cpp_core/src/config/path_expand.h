#pragma once

#include <string>

namespace coordinator_config {

// Expand a model/file path so configs are portable across machines.
//
// Two transformations, applied in order:
//  1. Substitute `${MATRIX_MODEL_DIR}` or `$MATRIX_MODEL_DIR` with the env value
//     (no-op if the env var is unset or empty).
//  2. If `MATRIX_MODEL_DIR` is set AND the path starts with a default model
//     root — legacy macOS `/Users/Shared/llama/models/` or Linux
//     `/opt/matrix/models/` — rewrite that prefix to `${MATRIX_MODEL_DIR}/`.
//     This makes the bundled agent configs and models.json portable without edits.
//
// Returns the path unchanged when no transformation applies.
//
// When MATRIX_MODEL_DIR is unset, platform_default_model_dir() stands in for it
// (the launch stack does not export it), so rewriting agrees with the proxy.
std::string expand_model_path(const std::string& path);

// Per-OS model root used when MATRIX_MODEL_DIR is unset: /Users/Shared/llama/models
// on macOS, /opt/matrix/models elsewhere. The single source for this default —
// matrix_env reads it too, so path rewriting and the proxy never disagree.
const char* platform_default_model_dir();

}  // namespace coordinator_config
