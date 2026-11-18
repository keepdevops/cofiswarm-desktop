#!/usr/bin/env bash
# migrate-opt-prefix.sh — move a pre-Oct-2026 install tree from /opt/matrix to
# /opt/cofiswarm-desktop, the install root every component now defaults to
# (DATA/config/stack-defaults.json). For a box set up with the old
# install-linux-tree.sh (or any --from/--to pair).
#
#   bash ccc_scripts/migrate-opt-prefix.sh            # dry run: report only
#   bash ccc_scripts/migrate-opt-prefix.sh --yes      # do it
#   options: --from DIR  --to DIR  --keep-symlink | --no-symlink
#
# What --yes does, in order:
#   1. refuses if anything is running from the old tree (stop with
#      cofiswarm-3-down.sh first) or if the new root already has content;
#   2. renames the tree (`mv`, sudo only when /opt is not writable);
#   3. repairs llama-server's library path. A static build (what the
#      installers now make) needs nothing. An older SHARED build has the
#      absolute build-tree path baked in; it is rewritten to the binary's own
#      directory (patchelf on Linux, install_name_tool + codesign on macOS),
#      see migrate-opt-relocate.sh;
#   4. only if that repair is impossible, leaves FROM as a symlink to TO so the
#      old path still resolves (--no-symlink: fail instead; --keep-symlink:
#      always leave one);
#   5. rewrites FROM -> TO in ccc_scripts/matrix-env.local.sh (backup kept as
#      .bak) and drops exports that now equal the built-in defaults;
#   6. checks llama-server's llama/ggml libraries load.
# Other files that still mention FROM (shell profiles, swarm-config.json) are
# listed, not edited — edit them, or pass --keep-symlink. Model paths under the
# legacy root are rewritten at load by path_expand anyway.
#
# Alternative to migrating: keep the old tree and export MATRIX_PREFIX=/opt/matrix
# plus MATRIX_MODEL_DIR=/opt/matrix/models in matrix-env.local.sh.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FROM=/opt/matrix
TO=/opt/cofiswarm-desktop
APPLY=0
SYMLINK=auto            # auto | keep | none
DEFAULT_PREFIX=/opt/cofiswarm-desktop
ENV_LOCAL="$SCRIPT_DIR/matrix-env.local.sh"

log()  { printf '[migrate] %s\n' "$*"; }
warn() { printf '[migrate] WARNING: %s\n' "$*" >&2; }
die()  { printf '[migrate] ERROR: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --yes)        APPLY=1 ;;
    --no-symlink)   SYMLINK=none ;;
    --keep-symlink) SYMLINK=keep ;;
    --from)       [ $# -ge 2 ] || die "--from needs a directory"; FROM="${2%/}"; shift ;;
    --to)         [ $# -ge 2 ] || die "--to needs a directory";   TO="${2%/}";   shift ;;
    -h|--help)    sed -n '2,32p' "$0"; exit 0 ;;
    *)            die "unknown argument: $1" ;;
  esac
  shift
done

case "$FROM" in /?*) ;; *) die "--from must be an absolute path, got '$FROM'" ;; esac
case "$TO"   in /?*) ;; *) die "--to must be an absolute path, got '$TO'" ;; esac
[ "$FROM" != "$TO" ] || die "--from and --to are the same path"

# Run a mutating command, with sudo only when the parent is not writable.
as_needed() {
  local parent="$1"; shift
  if [ -w "$parent" ]; then "$@"; else sudo "$@"; fi
}

# shellcheck source=migrate-opt-relocate.sh
. "$SCRIPT_DIR/migrate-opt-relocate.sh"

# ── state ────────────────────────────────────────────────────────────────────
if [ -L "$FROM" ]; then
  target="$(readlink "$FROM")"
  [ "$target" = "$TO" ] && { log "$FROM already links to $TO — nothing to move."; exit 0; }
  die "$FROM is a symlink to $target, not a tree; resolve it by hand"
fi
[ -d "$FROM" ] || { log "$FROM does not exist — nothing to migrate."; exit 0; }
if [ -e "$TO" ] && [ -n "$(ls -A "$TO" 2>/dev/null)" ]; then
  die "$TO already has content; this script does not merge trees. Inspect both and move by hand."
fi

running="$(pgrep -fl -- "$FROM/" 2>/dev/null || true)"
[ -z "$running" ] || die "processes are running from $FROM — stop the stack first:
$running"

BIN_REL="llama.cpp/build/bin/llama-server"
log "move      $FROM -> $TO ($(du -sh "$FROM" 2>/dev/null | cut -f1) on disk)"
if [ ! -x "$FROM/$BIN_REL" ]; then
  log "llama     no llama-server under $FROM (vLLM-only box?)"
elif needs_relocation "$(dirname "$FROM/$BIN_REL")" "$FROM"; then
  log "llama     shared build with an absolute library path under $FROM — will rewrite it"
else
  log "llama     self-contained or relative library path — nothing to repair"
fi
[ "$SYMLINK" = keep ] && log "symlink   $FROM -> $TO (--keep-symlink)"
[ -f "$ENV_LOCAL" ] && grep -q -- "$FROM" "$ENV_LOCAL" && log "rewrite   $ENV_LOCAL"

stale=()
for f in "$HOME/.bashrc" "$HOME/.profile" "$HOME/.bash_profile" "$HOME/.zshrc" \
         "$SCRIPT_DIR/../swarm-config.json" "$SCRIPT_DIR/swarm-config.json"; do
  [ -f "$f" ] && grep -q -- "$FROM" "$f" && stale+=("$f")
done
[ "${#stale[@]}" -eq 0 ] || warn "still mention $FROM (not edited): ${stale[*]}"

if [ "$APPLY" -eq 0 ]; then
  log "dry run — rerun with --yes to apply."
  exit 0
fi

# ── apply ────────────────────────────────────────────────────────────────────
[ -e "$TO" ] && { as_needed "$(dirname "$TO")" rmdir "$TO" || die "could not remove empty $TO"; }
as_needed "$(dirname "$FROM")" mv "$FROM" "$TO" || die "mv $FROM $TO failed"
log "moved $FROM -> $TO"

link_old_path() {
  as_needed "$(dirname "$FROM")" ln -s "$TO" "$FROM" || die "could not create symlink $FROM"
  log "linked $FROM -> $TO"
}

bin="$TO/$BIN_REL"
bindir="$(dirname "$bin")"
linked=0
if [ -x "$bin" ] && needs_relocation "$bindir" "$FROM"; then
  if ! relocate_bin "$bindir" "$FROM"; then
    [ "$SYMLINK" != none ] || die "could not rewrite llama-server's library path, and --no-symlink was given.
Fix by hand: sudo ln -s $TO $FROM  (or rebuild llama.cpp: bash ccc_scripts/install-linux.sh)"
    warn "could not rewrite llama-server's library path — leaving $FROM as a symlink instead"
    link_old_path; linked=1
  fi
fi
[ "$SYMLINK" = keep ] && [ "$linked" -eq 0 ] && link_old_path

if [ -f "$ENV_LOCAL" ] && grep -q -- "$FROM" "$ENV_LOCAL"; then
  cp "$ENV_LOCAL" "$ENV_LOCAL.bak" || die "could not back up $ENV_LOCAL"
  tmp="$(mktemp)"
  sed -e "s#$FROM/#$TO/#g" -e "s#$FROM\$#$TO#" "$ENV_LOCAL" > "$tmp" \
    || die "could not rewrite $ENV_LOCAL"
  if [ "$TO" = "$DEFAULT_PREFIX" ]; then
    # At the default root these equal what matrix-env.sh derives; an absolute
    # copy would only pin the path again (see write_env_local).
    grep -v -x -e "[[:space:]]*export[[:space:]]\{1,\}MATRIX_MODEL_DIR=$TO/models" \
               -e "[[:space:]]*export[[:space:]]\{1,\}MATRIX_LLAMA_SERVER=$TO/$BIN_REL" \
      "$tmp" > "$tmp.2" || true
    mv "$tmp.2" "$tmp"
  fi
  mv "$tmp" "$ENV_LOCAL" || die "could not write $ENV_LOCAL (original in .bak)"
  log "rewrote $ENV_LOCAL (backup: $ENV_LOCAL.bak)"
fi

# ── verify ───────────────────────────────────────────────────────────────────
if [ ! -x "$bin" ]; then
  warn "no llama-server at $bin — nothing to verify (vLLM-only box?)"
elif libs_resolve "$bin"; then
  log "llama-server libraries resolve: $bin"
else
  die "llama-server's libraries do not load: $bin
Restore the old path: sudo ln -s $TO $FROM  (or rebuild llama.cpp: bash ccc_scripts/install-linux.sh)"
fi
log "done. Bring the stack up with ./ccc_scripts/cofiswarm-2-launch.sh"
