#!/usr/bin/env bash
# install-linux-tree.sh — on-disk install tree for the Linux from-source
# installer. Sourced by install-linux.sh; not meant to run alone.
#
# Exports: MATRIX_PREFIX, MODEL_TIERS, create_install_tree, write_env_local
#
# The tree mirrors what the shipped configs ALREADY reference — every agent in
# DATA/config/agents/ points at models/{small,medium,large}/ and the RAG embedder
# at models/embed/. Those tier names are a contract.
#
# On Linux the model files themselves live at /etc/opt/llama/models, not under
# the install prefix. The prefix stays /opt/cofiswarm-desktop for llama.cpp.
# write_env_local exports MATRIX_MODEL_DIR so path_expand rewrites a config
# that still names the built-in /opt/cofiswarm-desktop/models root.
#
# Policy matches install-linux-pkgs.sh: this library NEVER creates anything
# unless ASSUME_YES=1. Otherwise it prints the exact command and returns
# non-zero so the caller can fail loudly.

MATRIX_PREFIX="${MATRIX_PREFIX:-/opt/cofiswarm-desktop}"
# GGUF / embedder files. Override with MATRIX_MODEL_DIR before running the installer.
LINUX_MODEL_DIR="${MATRIX_MODEL_DIR:-/etc/opt/llama/models}"

# Tier names are load-bearing: DATA/config/agents/*.json and swarm-config*.json
# hardcode these exact path segments. Renaming one orphans every model reference
# in the shipped configs, so they are a contract, not a preference.
MODEL_TIERS=(small medium large embed)

# tree_dirs — every directory the install needs, one per line.
tree_dirs() {
  local t
  echo "$MATRIX_PREFIX/llama.cpp"
  echo "$MATRIX_PREFIX/vllm"
  for t in "${MODEL_TIERS[@]}"; do
    echo "$LINUX_MODEL_DIR/$t"
  done
}

# path_needs_sudo <path> — true when the current user cannot create <path>.
# Walks up to the nearest EXISTING ancestor: /etc/opt/llama/models will not
# exist yet while /etc does, and it is that ancestor's writability that decides.
path_needs_sudo() {
  [ "$(id -u)" -eq 0 ] && return 1
  local d="$1"
  while [ ! -e "$d" ] && [ "$d" != "/" ]; do
    d="$(dirname "$d")"
  done
  [ ! -w "$d" ]
}

# needs_sudo — true when the current user cannot create $MATRIX_PREFIX.
needs_sudo() { path_needs_sudo "$MATRIX_PREFIX"; }

# create_install_tree — mkdir the missing directories, then hand ownership to
# the invoking user. Idempotent: existing directories are left untouched.
create_install_tree() {
  local missing=() d
  while IFS= read -r d; do
    [ -d "$d" ] || missing+=("$d")
  done < <(tree_dirs)

  if [ "${#missing[@]}" -eq 0 ]; then
    log "install tree already present at $MATRIX_PREFIX ✓"
    return 0
  fi

  local sudo_cmd="" d
  for d in "${missing[@]}"; do
    path_needs_sudo "$d" && sudo_cmd="sudo "
  done
  local cmd="${sudo_cmd}mkdir -p ${missing[*]}"

  if [ "${ASSUME_YES:-0}" != "1" ]; then
    err "install tree missing under $MATRIX_PREFIX (models at $LINUX_MODEL_DIR). Run this, or re-run with --yes:"
    hint ""
    hint "    $cmd"
    [ -n "$sudo_cmd" ] && hint "    sudo chown -R $(id -un):$(id -gn) $MATRIX_PREFIX $LINUX_MODEL_DIR"
    hint ""
    return 1
  fi

  if [ -n "$sudo_cmd" ] && ! command -v sudo >/dev/null 2>&1; then
    err "sudo not found and not running as root — cannot create $MATRIX_PREFIX or $LINUX_MODEL_DIR."
    err "Re-run with MATRIX_PREFIX and MATRIX_MODEL_DIR set somewhere writable."
    return 1
  fi

  log "creating install tree: ${missing[*]}"
  # shellcheck disable=SC2086
  ${sudo_cmd}mkdir -p "${missing[@]}" || { err "mkdir failed: $cmd"; return 1; }

  # The swarm runs unprivileged and must be able to drop downloaded GGUFs into
  # models/ without sudo — a root-owned tree looks fine here and fails later, at
  # the first model download, with a bare permission error.
  if [ -n "$sudo_cmd" ]; then
    sudo chown -R "$(id -un):$(id -gn)" "$MATRIX_PREFIX" "$LINUX_MODEL_DIR" \
      || { err "chown of $MATRIX_PREFIX or $LINUX_MODEL_DIR failed — models/ will not be writable by $(id -un)."; return 1; }
  fi
  log "install tree ready at $MATRIX_PREFIX (models at $LINUX_MODEL_DIR) ✓"
}

# write_env_local <path> — record machine paths in the gitignored local env file
# that matrix-env.sh sources. Appends only what is absent, so a hand-edited file
# is never clobbered.
write_env_local() {
  local envlocal="$1"
  local bin="$MATRIX_PREFIX/llama.cpp/build/bin/llama-server"
  local added=() header=""

  _env_has() { [ -f "$envlocal" ] && grep -q "^[[:space:]]*export[[:space:]]\+$1=" "$envlocal"; }

  # llama-server is written ONLY for a non-default prefix. At
  # /opt/cofiswarm-desktop the built-in default already resolves there, and
  # matrix-env.sh resolves it BEFORE it sources this file. The model dir is
  # different: Linux keeps GGUFs at /etc/opt/llama/models, so MATRIX_MODEL_DIR
  # has to be exported or the stack keeps looking under the prefix.
  if [ "$MATRIX_PREFIX" != "/opt/cofiswarm-desktop" ]; then
    _env_has MATRIX_LLAMA_SERVER || added+=("export MATRIX_LLAMA_SERVER=$bin")
  fi
  if [ "$LINUX_MODEL_DIR" != "/opt/cofiswarm-desktop/models" ]; then
    _env_has MATRIX_MODEL_DIR || added+=("export MATRIX_MODEL_DIR=$LINUX_MODEL_DIR")
  fi

  if [ "${#added[@]}" -eq 0 ]; then
    log "$(basename "$envlocal"): nothing to add (default prefix, or already set) — leaving it alone."
    return 0
  fi

  # Test for the file BEFORE the append redirect opens it — `>>` creates the
  # file, so a `[ -f ]` inside the redirected block always sees it as existing
  # and the header would never be written.
  [ -f "$envlocal" ] || header='# Machine-specific overrides, sourced by matrix-env.sh. Gitignored.'

  {
    [ -n "$header" ] && printf '%s\n' "$header"
    printf '%s\n' "${added[@]}"
  } >> "$envlocal" || {
    err "could not write $envlocal — set these by hand: ${added[*]}"
    return 1
  }

  log "wrote $(basename "$envlocal"): ${added[*]}"
}
