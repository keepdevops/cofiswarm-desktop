# Generated from DATA/config/stack-defaults.json by ccc_scripts/gen_stack_defaults.py.
# Do not edit. Sourced by stack-ports.sh, llama-bin.sh, model-dir.sh, and mlx-env.sh.
if [ -n "${_STACK_DEFAULTS_LOADED:-}" ]; then
  return 0
fi
_STACK_DEFAULTS_LOADED=1

STACK_PORT_NAMES=(
  MATRIX_UI_PORT
  MATRIX_PROXY_PORT
  ORCH_SIDECAR_PORT
  MATRIX_COORDINATOR_PORT
  RAG_INGEST_PORT
  RAG_EMBED_PORT
)
MATRIX_UI_PORT_DEFAULT=3000
MATRIX_PROXY_PORT_DEFAULT=3002
ORCH_SIDECAR_PORT_DEFAULT=3003
ORCH_SIDECAR_PORT_ALIAS=MLX_COORD_PORT
MATRIX_COORDINATOR_PORT_DEFAULT=8000
RAG_INGEST_PORT_DEFAULT=8001
RAG_EMBED_PORT_DEFAULT=8090
DYNAMIC_PORT_FIRST=8080
DYNAMIC_PORT_LAST=8099
PREFIX_DEFAULT='/opt/cofiswarm-desktop'
LLAMA_SERVER_SUFFIX='/llama.cpp/build/bin/llama-server'
MODEL_DIR_DEFAULT='/opt/cofiswarm-desktop/models'
LEGACY_MODEL_DIRS=(
  '/opt/matrix/models'
  '/Users/Shared/llama/models'
)
SLOTS_HOME_RELATIVE='.matrix/slots'
SLOTS_FALLBACK='/tmp/matrix-slots'
MLX_PREFIX_HOME_RELATIVE='miniforge3/envs/mlx-env'
MLX_SEARCH_ROOTS=(
  '~/miniforge3'
  '~/mambaforge'
  '~/miniconda3'
  '~/anaconda3'
  '/opt/homebrew/Caskroom/miniforge/base'
  '/opt/conda'
)
MLX_ENV_NAMES=(
  'matrix-mlx'
  'mlx-env'
  'mlx'
)
VLLM_ENV_NAME='matrix-vllm'
ACTIVE_CONFIG_DEFAULT='/tmp/matrix-active-config.json'
OWNED_LLAMA_PATTERN='llama-server.*--slot-save-path {slots}( |$)'
OWNED_MARKER_PATTERN='-X matrix_owner={slots}( |$)'
OWNED_EMBED_PATTERN='--embedding .*--slot-save-path {slots}/embed( |$)'
