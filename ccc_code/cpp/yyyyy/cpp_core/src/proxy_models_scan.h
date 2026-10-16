#pragma once

#include "json.hpp"

using json = nlohmann::json;

#include <string>

/// Scan MATRIX_MODEL_DIR (via global matrix env). No httplib.
json proxy_scan_models_from_env();

/// Scan ROOT: .gguf files (llama) and HuggingFace dirs, each listed once with
/// the backend that runs it on this host. Two plain directory levels deep.
json proxy_scan_models_dir(const std::string& root);

void proxy_append_docker_models(json& result);
