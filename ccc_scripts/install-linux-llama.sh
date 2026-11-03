#!/usr/bin/env bash
# install-linux-llama.sh — clone + build llama.cpp into the install tree.
# Sourced by install-linux.sh; not meant to run alone.
#
# Exports: LLAMA_SRC, LLAMA_BUILD, LLAMA_BIN, LLAMA_BACKEND, build_llama_cpp
#
# This produces exactly the binary MATRIX_LLAMA_SERVER already points at —
# matrix-env.sh and cofiswarm-2-launch.sh derive that path from MATRIX_PREFIX
# (write_env_local() pins it only for a non-default prefix). Every llama agent in
# ccc_config/agents/ is served by it.
#
# Whether it is built with CUDA is the whole difference between a GPU install and
# a CPU one: the proxy passes --n-gpu-layers 99 either way (gpu_detect.h), and a
# CPU-only binary silently ignores it. install-linux-cuda.sh decides that by
# setting CUDA_NVCC; this file only consumes it.

LLAMA_REPO_URL="${MATRIX_LLAMA_REPO:-https://github.com/ggml-org/llama.cpp}"
# Pinned, not upstream HEAD: the patches in llama-patches/ (the KV-cache gauges
# the proxy reads from /metrics) are written for one commit, recorded beside
# them in llama-patches/llama-ref. MATRIX_LLAMA_REF builds another; a patch
# that does not apply there stops the build.
LLAMA_PATCH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/llama-patches"
LLAMA_REF="${MATRIX_LLAMA_REF:-$(grep -v '^#' "$LLAMA_PATCH_DIR/llama-ref" 2>/dev/null | head -1)}"
LLAMA_SRC=""
LLAMA_BUILD=""
LLAMA_BIN=""
LLAMA_CLONED=""         # set by _llama_clone: the work tree is still empty
LLAMA_BACKEND=""        # cuda | cpu — what was actually built, not what was asked for
LLAMA_CMAKE_ARGS=()

llama_paths() {
  LLAMA_SRC="$MATRIX_PREFIX/llama.cpp"
  LLAMA_BUILD="$LLAMA_SRC/build"
  LLAMA_BIN="$LLAMA_BUILD/bin/llama-server"
}

# What the binary on disk can actually do. ggml builds each backend as its own
# shared library next to the binary; older and statically-linked builds pull
# libcudart into llama-server itself, so check both.
llama_binary_backend() {
  local f out=""
  for f in "$LLAMA_BUILD"/bin/libggml-cuda.*; do
    [ -e "$f" ] && { echo cuda; return; }
  done
  if command -v ldd >/dev/null 2>&1; then
    out="$(ldd "$LLAMA_BIN" 2>/dev/null)" || out=""
    case "$out" in *libcudart*|*libggml-cuda*) echo cuda; return ;; esac
  fi
  echo cpu
}

_llama_clone() {
  if [ -d "$LLAMA_SRC/.git" ]; then
    log "llama.cpp source already at $LLAMA_SRC ✓"
    return 0
  fi
  # A non-empty directory that is not a checkout belongs to someone else's build.
  if [ -d "$LLAMA_SRC" ] && [ -n "$(ls -A "$LLAMA_SRC" 2>/dev/null)" ]; then
    err "$LLAMA_SRC is not a git checkout and is not empty — refusing to clone over it."
    err "Move it aside, or point MATRIX_PREFIX somewhere else."
    return 1
  fi
  if [ ! -w "$MATRIX_PREFIX" ]; then
    err "$MATRIX_PREFIX is not writable by $(id -un) — cannot build llama.cpp there."
    err "This is what a tree created under sudo looks like. Fix it with:"
    hint ""
    hint "    sudo chown -R $(id -un):$(id -gn) $MATRIX_PREFIX"
    hint ""
    return 1
  fi
  # Treeless (--filter=tree:0), not shallow: a build input, not a repo to work
  # in, so no file history - but every commit, because llama.cpp's build number
  # (`llama-server --version`, bNNNNN) is the commit count. A --depth 1 clone
  # built "b1", which no scanner or bug report can place. `git pull` still works.
  # --no-checkout: _llama_pin checks out the pinned commit, not HEAD first.
  log "cloning llama.cpp (treeless) into $LLAMA_SRC …"
  git clone --filter=tree:0 --no-checkout "$LLAMA_REPO_URL" "$LLAMA_SRC" \
    || { err "git clone of $LLAMA_REPO_URL failed."; return 1; }
  LLAMA_CLONED=1
}

# Put the checkout on LLAMA_REF. Our own patch on top of it is the only local
# change this installer makes; anything else in the tree is someone's work, and
# is never checked out over.
_llama_pin() {
  local g=(git -C "$LLAMA_SRC") head
  case "$LLAMA_REF" in
    [0-9a-f]*) ;;
    *) err "no llama.cpp commit to build: $LLAMA_PATCH_DIR/llama-ref is missing or empty."; return 1 ;;
  esac
  # A tree cloned with --depth 1 (older installers) builds "b1" even at the
  # pin: fetch the commit history (treeless) so the build number is real.
  if [ "$("${g[@]}" rev-parse --is-shallow-repository)" = true ]; then
    log "fetching llama.cpp's commit history (treeless)…"
    "${g[@]}" fetch --quiet --unshallow --filter=tree:0 origin \
      || { err "git fetch --unshallow in $LLAMA_SRC failed."; return 1; }
  fi
  head="$("${g[@]}" rev-parse --verify --quiet HEAD)" || head=""
  # After --no-checkout HEAD names upstream's tip, which may BE the pin, but
  # nothing is on disk yet: a fresh clone always checks out.
  if [ -z "$LLAMA_CLONED" ] && [ -n "$head" ] && [ "$head" = "$("${g[@]}" rev-parse --verify --quiet "$LLAMA_REF^{commit}")" ]; then
    log "llama.cpp at the pinned ${LLAMA_REF:0:9} ✓"
    return 0
  fi
  if [ -z "$LLAMA_CLONED" ] && [ -n "$("${g[@]}" status --porcelain --untracked-files=no)" ]; then
    err "$LLAMA_SRC has local changes and is at ${head:0:9}, not the pinned ${LLAMA_REF:0:9}."
    err "Refusing to check out over them. If they are an old copy of our patch:"
    hint ""
    hint "    git -C $LLAMA_SRC apply --reverse $LLAMA_PATCH_DIR/<patch>"
    hint ""
    return 1
  fi
  if ! "${g[@]}" rev-parse --verify --quiet "$LLAMA_REF^{commit}" >/dev/null; then
    log "fetching llama.cpp ${LLAMA_REF:0:9}…"
    "${g[@]}" fetch --quiet --filter=tree:0 origin \
      || { err "git fetch in $LLAMA_SRC failed."; return 1; }
  fi
  log "checking out llama.cpp ${LLAMA_REF:0:9}…"
  "${g[@]}" -c advice.detachedHead=false checkout --detach "$LLAMA_REF" \
    || { err "git checkout of $LLAMA_REF in $LLAMA_SRC failed."; return 1; }
}

# Apply every llama-patches/*.patch, once. git apply is all-or-nothing per patch.
_llama_patch() {
  local p name
  for p in "$LLAMA_PATCH_DIR"/*.patch; do
    [ -e "$p" ] || { err "no patches in $LLAMA_PATCH_DIR — the stack needs kv-cache-metrics.patch."; return 1; }
    name="$(basename "$p")"
    # Reverse applies cleanly = already in the tree (a rerun after a failed build).
    if git -C "$LLAMA_SRC" apply --reverse --check "$p" 2>/dev/null; then
      log "$name already applied ✓"
      continue
    fi
    git -C "$LLAMA_SRC" apply "$p" \
      || { err "$name does not apply to llama.cpp $(git -C "$LLAMA_SRC" rev-parse --short HEAD) — see above."
           err "It is written for ${LLAMA_REF:0:9} (llama-patches/llama-ref)."; return 1; }
    log "applied $name ✓"
  done
}

# Where the binary on disk came from, against the pin. `--version` prints
# "version: … (build N, commit abcdef123)"; older builds "version: N (abcdef123)".
_llama_check_built() {
  local ver commit
  ver="$("$LLAMA_BIN" --version 2>&1)" || { warn "$LLAMA_BIN --version failed: ${ver:0:200}"; return 0; }
  commit="$(printf '%s' "$ver" | sed -nE 's/.*(commit |\()([0-9a-f]{7,}).*/\2/p' | head -1)"
  case "$LLAMA_REF" in
    "$commit"*) [ -n "$commit" ] && return 0 ;;
  esac
  warn "llama-server was built from ${commit:-an unknown commit}, not the pinned ${LLAMA_REF:0:9};"
  warn "  it may lack the KV-cache gauges the proxy reads (kv-cache-metrics.patch)."
  warn "  To rebuild at the pin: rm -rf $LLAMA_BUILD && re-run this installer."
}

_llama_args() {  # $1 = cuda|cpu
  LLAMA_CMAKE_ARGS=(
    -S "$LLAMA_SRC" -B "$LLAMA_BUILD"
    -DCMAKE_BUILD_TYPE=Release
    -DLLAMA_BUILD_TESTS=OFF
    -DLLAMA_BUILD_EXAMPLES=OFF
    -DLLAMA_BUILD_SERVER=ON
    # One self-contained llama-server: libllama/libggml linked in, not shipped
    # as .so files beside it. A shared build bakes the absolute build-tree
    # RPATH into the binary, so moving or copying the tree breaks it.
    -DBUILD_SHARED_LIBS=OFF
  )
  command -v ninja >/dev/null 2>&1 && LLAMA_CMAKE_ARGS+=(-G Ninja)
  # The server links libcurl by default (model pulls by URL). Without the dev
  # headers the configure dies; the stack never fetches models that way, so drop
  # the feature rather than the build.
  pkg-config --exists libcurl 2>/dev/null || LLAMA_CMAKE_ARGS+=(-DLLAMA_CURL=OFF)
  if [ "$1" = cuda ]; then
    LLAMA_CMAKE_ARGS+=(-DGGML_CUDA=ON)
    [ -n "${CUDA_ARCH:-}" ]     && LLAMA_CMAKE_ARGS+=(-DCMAKE_CUDA_ARCHITECTURES="$CUDA_ARCH")
    [ -n "${CUDA_HOST_CXX:-}" ] && LLAMA_CMAKE_ARGS+=(-DCMAKE_CUDA_HOST_COMPILER="$CUDA_HOST_CXX")
  fi
  return 0
}

# build_llama_cpp — clone if needed, configure, build, verify.
# CUDA is used when install-linux-cuda.sh left CUDA_NVCC set; a failed CUDA
# configure falls back to CPU LOUDLY rather than aborting the install, because a
# CPU-only llama-server still runs every agent, just slower.
build_llama_cpp() {
  llama_paths

  if [ -x "$LLAMA_BIN" ]; then
    LLAMA_BACKEND="$(llama_binary_backend)"
    log "llama-server already built: $LLAMA_BIN ($LLAMA_BACKEND) ✓"
    log "  to rebuild (e.g. to add CUDA): rm -rf $LLAMA_BUILD && re-run this installer."
    _llama_check_built
    return 0
  fi

  _llama_clone || return 1
  _llama_pin || return 1
  _llama_patch || return 1

  local want=cpu
  [ -n "${CUDA_NVCC:-}" ] && want=cuda

  log "configuring llama.cpp ($want)…"
  _llama_args "$want"
  if ! cmake "${LLAMA_CMAKE_ARGS[@]}"; then
    [ "$want" = cuda ] || { err "llama.cpp CMake configure failed — see the output above."; return 1; }
    err "CUDA configure failed — see the CMake output above."
    err "Falling back to a CPU-only llama.cpp so the stack still runs. To retry CUDA:"
    hint ""
    hint "    rm -rf $LLAMA_BUILD"
    hint "    cmake -S $LLAMA_SRC -B $LLAMA_BUILD -DGGML_CUDA=ON"
    hint ""
    # A half-written CUDA cache would poison the retry with stale entries.
    rm -rf "$LLAMA_BUILD"
    want=cpu
    _llama_args cpu
    cmake "${LLAMA_CMAKE_ARGS[@]}" || { err "CPU configure failed too — giving up on llama.cpp."; return 1; }
  fi

  log "building llama.cpp with $(nproc) jobs (several minutes)…"
  cmake --build "$LLAMA_BUILD" -j"$(nproc)" \
    || { err "llama.cpp build failed — see the output above."; return 1; }

  [ -x "$LLAMA_BIN" ] \
    || { err "build reported success but $LLAMA_BIN is missing."; return 1; }

  LLAMA_BACKEND="$(llama_binary_backend)"
  if [ "$want" = cuda ] && [ "$LLAMA_BACKEND" != cuda ]; then
    # -DGGML_CUDA=ON configured, yet nothing CUDA came out — never silent.
    warn "configured with -DGGML_CUDA=ON but the binary shows no CUDA backend;"
    warn "  llama-server will run on CPU. Check the build output for a skipped ggml-cuda."
  fi
  log "llama-server built: $LLAMA_BIN ($LLAMA_BACKEND) ✓"
}
