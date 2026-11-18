# Desktop stack ports. Numbers come from stack-defaults.sh, generated from
# DATA/config/stack-defaults.json. A bad value is reported, not ignored.
# shellcheck shell=bash
if [ -z "${_STACK_DEFAULTS_LOADED:-}" ]; then
  # shellcheck source=stack-defaults.sh
  . "$(dirname "${BASH_SOURCE[0]}")/stack-defaults.sh"
fi

# $1 name, $2 fallback, $3 optional alias used when the primary var is unset.
stack_port() {
  local name="$1" fallback="$2" alias="${3-}" raw="${!name-}"
  if [ -z "$raw" ] && [ -n "$alias" ]; then
    raw="${!alias-}"
    if [ -n "$raw" ]; then
      name="$alias"
    fi
  fi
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

# One port per line, in the same order as the JSON ports array.
stack_ports() {
  local name fallback_var alias_var
  for name in "${STACK_PORT_NAMES[@]}"; do
    fallback_var="${name}_DEFAULT"
    alias_var="${name}_ALIAS"
    stack_port "$name" "${!fallback_var}" "${!alias_var-}"
  done
}

# Slots directory. MATRIX_SLOTS_DIR, else $HOME/<relative>, else the fallback.
default_slots_dir() {
  if [ -n "${MATRIX_SLOTS_DIR:-}" ]; then
    printf '%s\n' "$MATRIX_SLOTS_DIR"
    return
  fi
  if [ -n "${HOME:-}" ]; then
    printf '%s\n' "${HOME}/${SLOTS_HOME_RELATIVE}"
    return
  fi
  printf '%s\n' "$SLOTS_FALLBACK"
}

# Substitute {slots} in an ownership pattern. $2 is the already-escaped directory.
apply_slots_pattern() {
  case "$1" in
    *'{slots}'*) ;;
    *) echo "stack-ports: pattern missing {slots}: $1" >&2; return 1 ;;
  esac
  printf '%s\n' "${1/\{slots\}/$2}"
}
