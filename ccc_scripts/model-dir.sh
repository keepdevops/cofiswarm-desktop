# Per-OS model root. Paths come from stack-defaults.sh.
# Honors MATRIX_MODEL_DIR when it is set.
# shellcheck shell=bash
if [ -z "${_STACK_DEFAULTS_LOADED:-}" ]; then
  # shellcheck source=stack-defaults.sh
  . "$(dirname "${BASH_SOURCE[0]}")/stack-defaults.sh"
fi

default_model_dir() {
  if [ -n "${MATRIX_MODEL_DIR:-}" ]; then
    printf '%s\n' "$MATRIX_MODEL_DIR"
    return
  fi
  if [ "$(uname -s)" = "Darwin" ]; then
    printf '%s\n' "$MODEL_DIR_DARWIN"
  else
    printf '%s\n' "$MODEL_DIR_LINUX"
  fi
}
