#!/usr/bin/env bash
# llama-pin.sh — put a llama.cpp checkout on the pinned commit and patch it.
# Sourced by install-linux-llama.sh (Linux) and llama.sh (macOS); not run alone.
# The caller defines log / err / hint (one line to stderr each).
#
# Pinned, not upstream HEAD: the patches in llama-patches/ (the KV-cache gauges
# the proxy reads from /metrics) are written for one commit, recorded beside
# them in llama-patches/llama-ref. MATRIX_LLAMA_REF builds another; a patch
# that does not apply there stops the build. To move the pin, re-port the
# patches, re-verify /metrics, recheck the llama.cpp entries in
# scan/grype-ignore.yaml, then bump llama-ref.
#
# Exports: LLAMA_PATCH_DIR, LLAMA_REF, LLAMA_CLONED, llama_pin, llama_patch

LLAMA_PATCH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/llama-patches"
LLAMA_REF="${MATRIX_LLAMA_REF:-$(grep -v '^#' "$LLAMA_PATCH_DIR/llama-ref" 2>/dev/null | head -1)}"
LLAMA_CLONED=""   # the caller sets it after a `git clone --no-checkout`: nothing on disk yet

# llama_pin SRC — put the checkout on LLAMA_REF. Our own patch on top of it is
# the only local change we make; anything else in the tree is someone's work,
# and is never checked out over.
llama_pin() {
  local src="$1" head
  local g=(git -C "$src")
  case "$LLAMA_REF" in
    [0-9a-f]*) ;;
    *) err "no llama.cpp commit to build: $LLAMA_PATCH_DIR/llama-ref is missing or empty."; return 1 ;;
  esac
  # A tree cloned with --depth 1 (older installers) builds "b1" even at the
  # pin: fetch the commit history (treeless) so the build number is real.
  if [ "$("${g[@]}" rev-parse --is-shallow-repository)" = true ]; then
    log "fetching llama.cpp's commit history (treeless)…"
    "${g[@]}" fetch --quiet --unshallow --filter=tree:0 origin \
      || { err "git fetch --unshallow in $src failed."; return 1; }
  fi
  head="$("${g[@]}" rev-parse --verify --quiet HEAD)" || head=""
  # After --no-checkout HEAD names upstream's tip, which may BE the pin, but
  # nothing is on disk yet: a fresh clone always checks out.
  if [ -z "$LLAMA_CLONED" ] && [ -n "$head" ] && [ "$head" = "$("${g[@]}" rev-parse --verify --quiet "$LLAMA_REF^{commit}")" ]; then
    log "llama.cpp at the pinned ${LLAMA_REF:0:9} ✓"
    return 0
  fi
  if [ -z "$LLAMA_CLONED" ] && [ -n "$("${g[@]}" status --porcelain --untracked-files=no)" ]; then
    err "$src has local changes and is at ${head:0:9}, not the pinned ${LLAMA_REF:0:9}."
    err "Refusing to check out over them. If they are an old copy of our patch:"
    hint ""
    hint "    git -C $src apply --reverse $LLAMA_PATCH_DIR/<patch>"
    hint ""
    return 1
  fi
  if ! "${g[@]}" rev-parse --verify --quiet "$LLAMA_REF^{commit}" >/dev/null; then
    log "fetching llama.cpp ${LLAMA_REF:0:9}…"
    "${g[@]}" fetch --quiet --filter=tree:0 origin \
      || { err "git fetch in $src failed."; return 1; }
  fi
  log "checking out llama.cpp ${LLAMA_REF:0:9}…"
  "${g[@]}" -c advice.detachedHead=false checkout --detach "$LLAMA_REF" \
    || { err "git checkout of $LLAMA_REF in $src failed."; return 1; }
}

# llama_patch SRC — apply every llama-patches/*.patch, once. git apply is
# all-or-nothing per patch.
llama_patch() {
  local src="$1" p name
  for p in "$LLAMA_PATCH_DIR"/*.patch; do
    [ -e "$p" ] || { err "no patches in $LLAMA_PATCH_DIR — the stack needs kv-cache-metrics.patch."; return 1; }
    name="$(basename "$p")"
    # Reverse applies cleanly = already in the tree (a rerun after a failed build).
    if git -C "$src" apply --reverse --check "$p" 2>/dev/null; then
      log "$name already applied ✓"
      continue
    fi
    git -C "$src" apply "$p" \
      || { err "$name does not apply to llama.cpp $(git -C "$src" rev-parse --short HEAD) — see above."
           err "It is written for ${LLAMA_REF:0:9} (llama-patches/llama-ref)."; return 1; }
    log "applied $name ✓"
  done
}
