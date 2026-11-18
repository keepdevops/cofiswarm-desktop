#pragma once
// Generated from DATA/config/stack-defaults.json by ccc_scripts/gen_stack_defaults.py.
// Do not edit.
namespace stack_defaults {

inline constexpr const char* kNameUi = "MATRIX_UI_PORT";
inline constexpr int kUi = 3000;
inline constexpr const char* kAliasUi = "";
inline constexpr const char* kNameProxy = "MATRIX_PROXY_PORT";
inline constexpr int kProxy = 3002;
inline constexpr const char* kAliasProxy = "";
inline constexpr const char* kNameOrchestrate = "ORCH_SIDECAR_PORT";
inline constexpr int kOrchestrate = 3003;
inline constexpr const char* kAliasOrchestrate = "MLX_COORD_PORT";
inline constexpr const char* kNameCoordinator = "MATRIX_COORDINATOR_PORT";
inline constexpr int kCoordinator = 8000;
inline constexpr const char* kAliasCoordinator = "";
inline constexpr const char* kNameRag = "RAG_INGEST_PORT";
inline constexpr int kRag = 8001;
inline constexpr const char* kAliasRag = "";
inline constexpr const char* kNameRagEmbed = "RAG_EMBED_PORT";
inline constexpr int kRagEmbed = 8090;
inline constexpr const char* kAliasRagEmbed = "";
inline constexpr int kDynamicPortFirst = 8080;
inline constexpr int kDynamicPortLast = 8099;
inline constexpr const char* kPrefix = "/opt/cofiswarm-desktop";
inline constexpr const char* kLlamaServerSuffix = "/llama.cpp/build/bin/llama-server";
inline constexpr const char* kModelDir = "/opt/cofiswarm-desktop/models";
inline constexpr const char* kLegacyModelDirs[] = {
    "/opt/matrix/models",
    "/Users/Shared/llama/models",
};
inline constexpr int kLegacyModelDirCount = sizeof(kLegacyModelDirs) / sizeof(kLegacyModelDirs[0]);
inline constexpr const char* kSlotsHomeRelative = ".matrix/slots";
inline constexpr const char* kSlotsFallback = "/tmp/matrix-slots";
inline constexpr const char* kMlxPrefixHomeRelative = "miniforge3/envs/mlx-env";
inline constexpr const char* kMlxSearchRoots[] = {
    "~/miniforge3",
    "~/mambaforge",
    "~/miniconda3",
    "~/anaconda3",
    "/opt/homebrew/Caskroom/miniforge/base",
    "/opt/conda",
};
inline constexpr int kMlxSearchRootCount = sizeof(kMlxSearchRoots) / sizeof(kMlxSearchRoots[0]);
inline constexpr const char* kMlxEnvNames[] = {
    "matrix-mlx",
    "mlx-env",
    "mlx",
};
inline constexpr int kMlxEnvNameCount = sizeof(kMlxEnvNames) / sizeof(kMlxEnvNames[0]);
inline constexpr const char* kVllmEnvName = "matrix-vllm";
inline constexpr const char* kActiveConfig = "/tmp/matrix-active-config.json";
inline constexpr const char* kOwnedLlama = "llama-server.*--slot-save-path {slots}( |$)";
inline constexpr const char* kOwnedMarker = "-X matrix_owner={slots}( |$)";
inline constexpr const char* kOwnedEmbed = "--embedding .*--slot-save-path {slots}/embed( |$)";

}  // namespace stack_defaults
