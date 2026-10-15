# llama-server path. The strings come from stack-defaults.sh.
# MATRIX_LLAMA_SERVER wins. Linux stays under MATRIX_PREFIX (default the
# table's linuxPrefix), the tree install-linux-tree.sh writes.
# shellcheck shell=bash
if [ -z "${_STACK_DEFAULTS_LOADED:-}" ]; then
  # shellcheck source=stack-defaults.sh
  . "$(dirname "${BASH_SOURCE[0]}")/stack-defaults.sh"
fi

default_llama_server() {
  if [ -n "${MATRIX_LLAMA_SERVER:-}" ]; then
    printf '%s\n' "$MATRIX_LLAMA_SERVER"
    return
  fi
  if [ "$(uname -s)" = "Darwin" ]; then
    printf '%s\n' "$LLAMA_SERVER_DARWIN"
  else
    printf '%s\n' "${MATRIX_PREFIX:-$LLAMA_SERVER_LINUX_PREFIX}${LLAMA_SERVER_LINUX_SUFFIX}"
  fi
}
