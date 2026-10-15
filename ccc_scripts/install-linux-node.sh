#!/usr/bin/env bash
# install-linux-node.sh — Node.js bootstrap for the Linux from-source installer.
# Sourced by install-linux.sh AFTER install-linux-pkgs.sh (it uses log/warn/err/
# hint from there); not meant to run alone.
#
# Exports: MATRIX_NODE_VERSION, NODE_MAJOR_MIN, node_major, ensure_node, write_nvmrc
#
# Why nvm and not the distro package: every supported distro ships a nodejs far
# below what this repo needs, and on apt the package is frequently EOL Node 18.
# Installing that would give a stack that builds and then fails at runtime, which
# is exactly the silent breakage this installer exists to prevent. nvm is
# per-user, needs no sudo, and pins an exact version.
#
# Why Node 22 and not the newest release: Node 20 reached end-of-life on
# 2026-04-30, so it is the deprecated line we must clear. Of what remains, 22
# ('Jod', supported to 2027-04-30) is the version this repo's toolchain is
# actually proven against — react-scripts 5.0.1 and craco are from the Node 18
# era, and 22 is the conservative choice above the EOL line. 24 is a valid Active
# LTS; set MATRIX_NODE_VERSION=24 to take it.
#
# Policy matches install-linux-pkgs.sh and install-linux-tree.sh: this library
# NEVER installs anything unless ASSUME_YES=1. Otherwise it prints the exact
# commands and returns non-zero so the caller can fail loudly.

# The major we install. Overridable for a box that must run something else.
MATRIX_NODE_VERSION="${MATRIX_NODE_VERSION:-22}"

# The floor we ACCEPT. Deliberately lower than what we install: an existing
# Node 22/24/26 is fine and must not be churned just to match the pin. 20 is
# rejected because it is EOL — no security fixes, and npm on it is old enough to
# resolve this tree's dependencies differently.
NODE_MAJOR_MIN="${NODE_MAJOR_MIN:-22}"

# Pinned nvm installer tag — never 'master'. An unpinned installer means the
# bootstrap can change under us between two runs of the same committed script.
MATRIX_NVM_VERSION="${MATRIX_NVM_VERSION:-v0.40.6}"

NVM_DIR="${NVM_DIR:-$HOME/.nvm}"

# node_major — major version of the node on PATH, or 0 when there is none.
# Always succeeds, so callers can use it under `set -e` without a guard.
node_major() {
  command -v node >/dev/null 2>&1 || { echo 0; return 0; }
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

# load_nvm — make the `nvm` shell function available in THIS shell.
# Returns non-zero when nvm is not installed.
load_nvm() {
  [ -s "$NVM_DIR/nvm.sh" ] || return 1

  # nvm.sh is written for interactive shells: it reads variables that are unset
  # (so `set -u` aborts the source) and its last command can exit non-zero (so
  # `set -e` kills the installer). install-linux.sh runs with `set -euo pipefail`,
  # so relax both across the source and restore exactly what was in effect —
  # `set +o` prints the current options as re-executable commands.
  local restore
  restore="$(set +o)"
  set +u +e
  # shellcheck disable=SC1090,SC1091
  . "$NVM_DIR/nvm.sh" --no-use
  eval "$restore"

  # `command -v` finds shell functions, which is what nvm is — there is no
  # nvm binary on PATH, so a `[ -x ]` test here would always fail.
  command -v nvm >/dev/null 2>&1
}

# install_nvm — fetch and run the pinned nvm installer. Caller has already
# cleared the ASSUME_YES gate.
install_nvm() {
  command -v curl >/dev/null 2>&1 || { err "curl not found — cannot download nvm."; return 1; }

  local url="https://raw.githubusercontent.com/nvm-sh/nvm/${MATRIX_NVM_VERSION}/install.sh"
  log "installing nvm ${MATRIX_NVM_VERSION} into $NVM_DIR…"

  # `curl | bash` is nvm's only supported install path. The caller's `pipefail`
  # is what makes it safe: without it a failed download would pipe an empty body
  # into bash, which exits 0 and reports a successful install of nothing.
  curl -fsSL "$url" | bash \
    || { err "nvm install failed: curl -o- $url | bash"; return 1; }

  load_nvm || { err "nvm installed but $NVM_DIR/nvm.sh did not load — install by hand."; return 1; }
}

# ensure_node — guarantee a supported Node on PATH for the rest of this script.
#
# The PATH change survives because install-linux.sh SOURCES this library, so
# `nvm use` mutates the installer's own environment and stage 5's `npm install`
# picks it up. It does NOT reach back into the user's interactive shell — hence
# `nvm alias default`, which is what makes the new Node stick for later sessions.
ensure_node() {
  local cur
  cur="$(node_major)"

  if [ "$cur" -ge "$NODE_MAJOR_MIN" ]; then
    log "node $(node -v) ✓ (>= $NODE_MAJOR_MIN)"
    return 0
  fi

  if [ "$cur" -eq 0 ]; then
    log "Node not found — need >= $NODE_MAJOR_MIN."
  else
    log "Node $(node -v) is below the supported floor — need >= $NODE_MAJOR_MIN."
  fi

  # Single gate for the whole stage: everything below this point writes to disk.
  if [ "${ASSUME_YES:-0}" != "1" ]; then
    err "Node $MATRIX_NODE_VERSION would be installed via nvm. Run this, or re-run with --yes:"
    hint ""
    hint "    curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/${MATRIX_NVM_VERSION}/install.sh | bash"
    hint "    export NVM_DIR=\"$NVM_DIR\" && . \"\$NVM_DIR/nvm.sh\""
    hint "    nvm install $MATRIX_NODE_VERSION && nvm alias default $MATRIX_NODE_VERSION"
    hint ""
    return 1
  fi

  if ! load_nvm; then
    install_nvm || return 1
  fi

  log "installing Node $MATRIX_NODE_VERSION via nvm…"
  nvm install "$MATRIX_NODE_VERSION" \
    || { err "nvm install $MATRIX_NODE_VERSION failed — see the output above."; return 1; }

  # Explicit `use`: `nvm install` activates the new version only when it had to
  # download it. On a re-run where 22 is already present it is a no-op and the
  # shell would keep the old default, so the installer would build against the
  # EOL Node it just told the user it had replaced.
  nvm use "$MATRIX_NODE_VERSION" >/dev/null \
    || { err "nvm use $MATRIX_NODE_VERSION failed."; return 1; }

  # Not fatal: the build in front of us now has its Node. A missing default only
  # costs the user an `nvm use` in their next shell, so warn rather than abort.
  nvm alias default "$MATRIX_NODE_VERSION" >/dev/null 2>&1 \
    || warn "could not set the nvm default alias — new shells may still start on the old Node."

  cur="$(node_major)"
  [ "$cur" -ge "$NODE_MAJOR_MIN" ] \
    || { err "after nvm install, node is still $(node -v 2>/dev/null || echo 'absent') — aborting."; return 1; }

  log "node $(node -v) via nvm ✓  (npm $(npm -v 2>/dev/null || echo '?'))"
}

# write_nvmrc <path> — pin the major for `nvm use` in this repo. Never clobbers
# an existing file: a contributor who pinned a different version did so on
# purpose, and this installer is not the authority on their box.
write_nvmrc() {
  local f="$1" existing
  if [ -f "$f" ]; then
    existing="$(tr -d '[:space:]' < "$f" 2>/dev/null || true)"
    log "$(basename "$f") already present (${existing:-empty}) — leaving it alone."
    return 0
  fi
  printf '%s\n' "$MATRIX_NODE_VERSION" > "$f" \
    || { err "could not write $f — pin Node $MATRIX_NODE_VERSION by hand."; return 1; }
  log "wrote $(basename "$f"): $MATRIX_NODE_VERSION"
}
