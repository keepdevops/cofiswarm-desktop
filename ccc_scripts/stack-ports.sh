# Desktop stack ports. Same numbers as cpp_core/src/stack_ports.h
# and orchestration/stack_ports.py. A bad value is reported, not ignored.
stack_port() {
  local name="$1" fallback="$2" raw="${!name-}"
  if [ -z "$raw" ]; then
    printf '%s\n' "$fallback"
    return
  fi
  case "$raw" in
    ''|*[!0-9]*)
      echo "stack-ports: ${name}=${raw} is not a port; using ${fallback}" >&2
      printf '%s\n' "$fallback"
      return
      ;;
  esac
  if [ "$raw" -le 0 ] || [ "$raw" -ge 65536 ]; then
    echo "stack-ports: ${name}=${raw} is out of range; using ${fallback}" >&2
    printf '%s\n' "$fallback"
    return
  fi
  printf '%s\n' "$raw"
}

# One port per line, in the same order as Python PORT_ENV.
stack_ports() {
  stack_port MATRIX_UI_PORT 3000
  stack_port MATRIX_PROXY_PORT 3002
  stack_port ORCH_SIDECAR_PORT 3003
  stack_port MATRIX_COORDINATOR_PORT 8000
  stack_port RAG_INGEST_PORT 8001
  stack_port FILES_SIDECAR_PORT 8002
}

# Slots directory. Same fallback as matrix_env.cpp / lifecycle/_owned.py.
default_slots_dir() {
  if [ -n "${MATRIX_SLOTS_DIR:-}" ]; then
    printf '%s\n' "$MATRIX_SLOTS_DIR"
    return
  fi
  if [ -n "${HOME:-}" ]; then
    printf '%s\n' "${HOME}/.matrix/slots"
    return
  fi
  printf '%s\n' "/tmp/matrix-slots"
}
