# llama-server path. Same defaults as orchestration/llama_bin.py and
# matrix_env.cpp. MATRIX_LLAMA_SERVER wins. Linux stays under MATRIX_PREFIX
# (default /opt/matrix), the tree install-linux-tree.sh writes.
default_llama_server() {
  if [ -n "${MATRIX_LLAMA_SERVER:-}" ]; then
    printf '%s\n' "$MATRIX_LLAMA_SERVER"
    return
  fi
  if [ "$(uname -s)" = "Darwin" ]; then
    printf '%s\n' "/Users/Shared/llama/llama.cpp-master/build/bin/llama-server"
  else
    printf '%s\n' "${MATRIX_PREFIX:-/opt/matrix}/llama.cpp/build/bin/llama-server"
  fi
}
