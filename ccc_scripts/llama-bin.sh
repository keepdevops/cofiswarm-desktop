# llama-server path. The strings come from stack-defaults.sh.
# MATRIX_LLAMA_SERVER wins. Otherwise ${MATRIX_PREFIX:-/opt/cofiswarm-desktop}
# /llama.cpp/build/bin/llama-server on every OS — the tree install-linux-tree.sh
# writes, and where the macOS build lives since the /opt move.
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
  printf '%s\n' "${MATRIX_PREFIX:-$PREFIX_DEFAULT}${LLAMA_SERVER_SUFFIX}"
}
