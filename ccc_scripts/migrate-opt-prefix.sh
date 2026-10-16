#!/usr/bin/env bash
# migrate-opt-prefix.sh — move a pre-Oct-2026 install tree from /opt/matrix to
# /opt/cofiswarm-desktop, the install root every component now defaults to
# (ccc_config/stack-defaults.json). For a Linux box set up with the old
# install-linux-tree.sh.
#
#   bash ccc_scripts/migrate-opt-prefix.sh            # dry run: report only
#   bash ccc_scripts/migrate-opt-prefix.sh --yes      # do it
#   options: --from DIR  --to DIR  --no-symlink
#
# What --yes does, in order:
#   1. refuses if anything is running from the old tree (stop with
#      cofiswarm-3-down.sh first) or if the new root already has content;
#   2. renames the tree (`mv`, sudo only when /opt is not writable);
#   3. leaves FROM as a symlink to TO. llama.cpp's CMake build bakes the
#      ABSOLUTE build-tree RPATH into llama-server, so without the link the
#      moved binary cannot find libllama.so. --no-symlink skips it; the
#      script then fails loudly if ldd reports a missing library;
#   4. rewrites FROM -> TO in ccc_scripts/matrix-env.local.sh (backup kept as
#      .bak) and drops a MATRIX_MODEL_DIR export that now equals the default.
# Other files that still mention FROM (shell profiles, swarm-config.json) are
# listed, not edited; the symlink keeps them working, and model paths under
# the legacy root are rewritten at load by path_expand anyway.
#
# Alternative to migrating: keep the old tree and export MATRIX_PREFIX=/opt/matrix
# plus MATRIX_MODEL_DIR=/opt/matrix/models in matrix-env.local.sh.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FROM=/opt/matrix
TO=/opt/cofiswarm-desktop
APPLY=0
SYMLINK=1
ENV_LOCAL="$SCRIPT_DIR/matrix-env.local.sh"

log()  { printf '[migrate] %s\n' "$*"; }
warn() { printf '[migrate] WARNING: %s\n' "$*" >&2; }
die()  { printf '[migrate] ERROR: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --yes)        APPLY=1 ;;
    --no-symlink) SYMLINK=0 ;;
    --from)       [ $# -ge 2 ] || die "--from needs a directory"; FROM="${2%/}"; shift ;;
    --to)         [ $# -ge 2 ] || die "--to needs a directory";   TO="${2%/}";   shift ;;
    -h|--help)    sed -n '2,27p' "$0"; exit 0 ;;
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
[ "$SYMLINK" -eq 1 ] && log "symlink   $FROM -> $TO (keeps llama-server's build-tree RPATH valid)"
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

if [ "$SYMLINK" -eq 1 ]; then
  as_needed "$(dirname "$FROM")" ln -s "$TO" "$FROM" || die "could not create symlink $FROM"
  log "linked $FROM -> $TO"
fi

if [ -f "$ENV_LOCAL" ] && grep -q -- "$FROM" "$ENV_LOCAL"; then
  cp "$ENV_LOCAL" "$ENV_LOCAL.bak" || die "could not back up $ENV_LOCAL"
  tmp="$(mktemp)"
  sed -e "s#$FROM/#$TO/#g" -e "s#$FROM\$#$TO#" "$ENV_LOCAL" \
    | grep -v -x "[[:space:]]*export[[:space:]]\{1,\}MATRIX_MODEL_DIR=$TO/models" > "$tmp" || true
  mv "$tmp" "$ENV_LOCAL" || die "could not write $ENV_LOCAL (original in .bak)"
  log "rewrote $ENV_LOCAL (backup: $ENV_LOCAL.bak)"
fi

# ── verify ───────────────────────────────────────────────────────────────────
bin="$TO/$BIN_REL"
if [ ! -x "$bin" ]; then
  warn "no llama-server at $bin — nothing to verify (vLLM-only box?)"
elif command -v ldd >/dev/null 2>&1; then
  missing="$(ldd "$bin" 2>&1 | grep 'not found' || true)"
  if [ -n "$missing" ]; then
    die "llama-server has unresolved libraries:
$missing
Restore the link: sudo ln -s $TO $FROM  (or rebuild: bash ccc_scripts/install-linux-tree.sh)"
  fi
  log "llama-server libraries resolve: $bin"
else
  warn "ldd not available — run '$bin --version' to confirm it loads"
fi
log "done. Bring the stack up with ./ccc_scripts/cofiswarm-2-launch.sh"
