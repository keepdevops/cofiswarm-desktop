# Per-OS model root. Same paths as path_expand.cpp platform_default_model_dir
# and orchestration/model_dir.py. Honors MATRIX_MODEL_DIR when it is set.
default_model_dir() {
  if [ -n "${MATRIX_MODEL_DIR:-}" ]; then
    printf '%s\n' "$MATRIX_MODEL_DIR"
    return
  fi
  if [ "$(uname -s)" = "Darwin" ]; then
    printf '%s\n' "/Users/Shared/llama/models"
  else
    printf '%s\n' "/opt/matrix/models"
  fi
}
