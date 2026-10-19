# llama-source.sh — the one llama.cpp source every builder compiles: a pinned
# commit with ccc_scripts/llama-patches/*.patch applied on top. Sourced by
# install-linux-llama.sh, build-llama-cuda.sh and llama.sh.
#
# Pinned, not "latest": the builders used to `git pull`, which moved the tree
# past the commit the KV-metrics patch targets and the patch stopped applying.
# To move to a newer llama.cpp, rebase every patch onto it and bump the pin in
# the same change. MATRIX_LLAMA_REF overrides the pin for a one-off build.
# shellcheck shell=bash

LLAMA_PIN_DEFAULT=6420cf5dd588c68e48657a0bbd82bb3bd5ac7209
LLAMA_REPO_DEFAULT=https://github.com/ggml-org/llama.cpp.git
_LLAMA_PATCH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/llama-patches"

# llama_source_prepare DIR — clone DIR if absent, move it to the pin, apply the
# patches. Idempotent: a tree already at the pin with the patches applied is
# left untouched (no mtime churn, so no rebuild). Refuses to discard local edits
# that are not ours. Non-zero with a message on any failure.
llama_source_prepare() {
  local dir="$1"
  local pin="${MATRIX_LLAMA_REF:-$LLAMA_PIN_DEFAULT}"
  local url="${MATRIX_LLAMA_REPO:-$LLAMA_REPO_DEFAULT}"
  local p i head want patches=()
  for p in "$_LLAMA_PATCH_DIR"/*.patch; do [ -f "$p" ] && patches+=("$p"); done

  if [ ! -d "$dir/.git" ]; then
    if [ -d "$dir" ] && [ -n "$(ls -A "$dir" 2>/dev/null)" ]; then
      echo "❌ $dir is not a git checkout and is not empty — move it aside and re-run." >&2
      return 1
    fi
    echo "📥 fetching llama.cpp ${pin:0:9} into $dir…"
    { git init -q "$dir" && git -C "$dir" remote add origin "$url" \
        && git -C "$dir" fetch -q --depth 1 origin "$pin" \
        && git -C "$dir" checkout -q --detach FETCH_HEAD; } \
      || { echo "❌ could not fetch llama.cpp $pin from $url" >&2; return 1; }
  fi

  # Shallow clones lack older commits; fetch the pin only when it is missing.
  if ! git -C "$dir" cat-file -e "$pin^{commit}" 2>/dev/null; then
    git -C "$dir" fetch -q --depth 1 origin "$pin" \
      || { echo "❌ could not fetch llama.cpp $pin from $(git -C "$dir" remote get-url origin)" >&2; return 1; }
  fi
  head="$(git -C "$dir" rev-parse HEAD)"
  want="$(git -C "$dir" rev-parse "$pin^{commit}")"

  if [ "$head" = "$want" ] && _llama_patches_applied "$dir" "${patches[@]}"; then
    echo "📁 llama.cpp at ${want:0:9} + ${#patches[@]} patch(es) — already prepared"
    return 0
  fi

  # Take our patches back out (newest first), so what remains is either a
  # clean tree or someone's own edits — which stop the build, never get lost.
  for (( i=${#patches[@]}-1; i>=0; i-- )); do
    git -C "$dir" apply --reverse --check "${patches[$i]}" 2>/dev/null \
      && git -C "$dir" apply --reverse "${patches[$i]}"
  done
  if [ -n "$(git -C "$dir" status --porcelain --untracked-files=no)" ]; then
    echo "❌ $dir has local changes that are not from llama-patches/:" >&2
    git -C "$dir" status --short --untracked-files=no >&2
    echo "   Commit or stash them (or move the tree aside), then re-run." >&2
    return 1
  fi

  if [ "$head" != "$want" ]; then
    echo "📌 moving llama.cpp ${head:0:9} → pinned ${want:0:9}"
    git -C "$dir" checkout -q --detach "$want" \
      || { echo "❌ git checkout $want failed in $dir" >&2; return 1; }
  fi

  for p in "${patches[@]}"; do
    if ! git -C "$dir" apply --check "$p" 2>/dev/null; then
      echo "❌ $(basename "$p") does not apply to llama.cpp ${want:0:9}." >&2
      echo "   Rebase it onto that commit (see the patch header), or set MATRIX_LLAMA_REF to the commit it targets." >&2
      git -C "$dir" apply --check "$p" >&2 || true
      return 1
    fi
    git -C "$dir" apply "$p"
    echo "🩹 applied $(basename "$p")"
  done
  echo "📁 llama.cpp at ${want:0:9} + ${#patches[@]} patch(es)"
}

# _llama_patches_applied DIR PATCH... — true when every patch is in the tree
# and nothing else is modified.
_llama_patches_applied() {
  local dir="$1" p; shift
  for p in "$@"; do
    git -C "$dir" apply --reverse --check "$p" 2>/dev/null || return 1
  done
  # Exactly the patched files modified, nothing more.
  local changed patched
  changed="$(git -C "$dir" diff --name-only | sort)"
  patched="$(for p in "$@"; do git apply --numstat "$p" | cut -f3; done | sort -u)"
  [ "$changed" = "$patched" ]
}
