#!/usr/bin/env bash
# install-linux-cuda.sh — GPU detection + CUDA toolkit for the Linux from-source
# installer. Sourced by install-linux.sh; not meant to run alone.
#
# Exports: GPU_VENDOR, CUDA_NVCC, CUDA_ARCH, CUDA_HOST_CXX,
#          detect_gpu_vendor, find_nvcc, ensure_cuda, stage_cuda (stage 5/9 of
#          install-linux.sh; reads DO_CUDA/CHECK_ONLY, sets CUDA_OK as a GLOBAL)
#
# Why this stage exists: the proxy already offloads to a GPU on its own —
# ccc_code/cpp/yyyyy/cpp_core/src/gpu_detect.h defaults every llama group to
# --n-gpu-layers 99 the moment it sees /dev/nvidiactl, and no agent config pins
# gpu_layers. That default buys nothing if llama.cpp itself was built without
# CUDA: a CPU-only binary accepts the flag and ignores it. So whether this is a
# GPU install or not is decided HERE, at build time, not in any config file.
#
# Policy matches install-linux-pkgs.sh: nothing is installed unless ASSUME_YES=1.
# Nothing here is ever fatal — a box with no CUDA still gets a working CPU stack,
# so every failure path returns non-zero and lets the caller carry on.

GPU_VENDOR=""      # nvidia | amd | none
CUDA_NVCC=""       # absolute path to nvcc, empty when absent
CUDA_ARCH=""       # value for -DCMAKE_CUDA_ARCHITECTURES
CUDA_HOST_CXX=""   # value for -DCMAKE_CUDA_HOST_COMPILER, empty when unneeded

# ── GPU presence ─────────────────────────────────────────────────────────────
# Same ground truth as gpu_detect.h: kernel device nodes first, tooling on PATH
# only as a fallback (nvidia-smi can be installed on a box with no GPU, and
# missing on one with a working driver). The two MUST agree — that header
# decides how many layers to offload, this decides whether the binary being
# handed that number can offload at all.
detect_gpu_vendor() {
  if   [ -e /proc/driver/nvidia/version ] || [ -e /dev/nvidiactl ]; then GPU_VENDOR=nvidia
  elif [ -e /dev/kfd ];                                             then GPU_VENDOR=amd
  elif command -v nvidia-smi >/dev/null 2>&1;                       then GPU_VENDOR=nvidia
  else                                                                   GPU_VENDOR=none
  fi
}

# ── nvcc ─────────────────────────────────────────────────────────────────────
# PATH first, then the two prefixes distro and NVIDIA-repo packages use. A
# non-matching glob stays literal and simply fails the -x test.
find_nvcc() {
  local c
  if command -v nvcc >/dev/null 2>&1; then
    CUDA_NVCC="$(command -v nvcc)"
    return 0
  fi
  for c in /usr/local/cuda/bin/nvcc /usr/local/cuda-*/bin/nvcc /opt/cuda/bin/nvcc; do
    [ -x "$c" ] && { CUDA_NVCC="$c"; return 0; }
  done
  return 1
}

cuda_release() {
  [ -n "$CUDA_NVCC" ] || { echo "unknown"; return; }
  local v
  v="$("$CUDA_NVCC" --version 2>/dev/null | awk '/release/ { print $(NF-1) $NF; exit }')"
  echo "${v:-unknown}"
}

# ── compute capability ───────────────────────────────────────────────────────
# "8.6" → "86", which is what CMAKE_CUDA_ARCHITECTURES wants. Multiple GPUs give
# one line each, joined with ';' into a CMake list. The compute_cap query is not
# supported by every driver; anything that comes back non-numeric falls through
# to CMake's own "native" (3.24+, and stage 3 already requires cmake ≥ 3.20 —
# 'native' just resolves to the installed GPU at configure time).
detect_cuda_arch() {
  if [ -n "${MATRIX_CUDA_ARCH:-}" ]; then
    CUDA_ARCH="$MATRIX_CUDA_ARCH"
    log "CUDA arch: $CUDA_ARCH (from MATRIX_CUDA_ARCH)"
    return 0
  fi
  local caps=""
  if command -v nvidia-smi >/dev/null 2>&1; then
    caps="$(nvidia-smi --query-gpu=compute_cap --format=csv,noheader 2>/dev/null \
            | tr -d ' .' | sort -u | tr '\n' ';')"
    caps="${caps%;}"
  fi
  case "$caps" in
    ""|*[!0-9\;]*) CUDA_ARCH="native"
                   log "CUDA arch: native (driver did not report a compute capability)" ;;
    *)             CUDA_ARCH="$caps"
                   log "CUDA arch: $CUDA_ARCH (from nvidia-smi)" ;;
  esac
}

# ── host compiler ────────────────────────────────────────────────────────────
# nvcc refuses a host compiler newer than the one its CUDA release was built
# against ("unsupported GNU version! gcc versions later than 12.1 are not
# supported"), and distro CUDA is routinely older than the distro gcc — Ubuntu
# 24.04 ships CUDA 12.0 alongside gcc 13. Rather than carry a CUDA→gcc table
# that rots with every release, compile a trivial kernel and read the supported
# major straight out of nvcc's own complaint.
_cuda_hostcc_pkg() {  # $1 = gcc major → distro package name, empty if unknown
  case "$PKG_MGR" in
    apt)    echo "g++-$1" ;;
    zypper) echo "gcc$1-c++" ;;
    pacman) echo "gcc$1" ;;
    dnf)    echo "gcc-c++" ;;   # Fedora/RHEL ship one gcc; a mismatch needs cuda-gcc
    *)      echo "" ;;
  esac
}

cuda_host_compiler() {
  local tmp src log_file major cand pkg
  tmp="$(mktemp -d)" || { warn "mktemp failed — skipping the CUDA host-compiler probe."; return 1; }
  src="$tmp/probe.cu"; log_file="$tmp/probe.log"
  printf '__global__ void k() {}\nint main() { k<<<1,1>>>(); return 0; }\n' > "$src"

  if "$CUDA_NVCC" -c "$src" -o "$tmp/probe.o" >"$log_file" 2>&1; then
    CUDA_HOST_CXX=""
    log "CUDA host compiler: system default accepted by nvcc ✓"
    rm -rf "$tmp"; return 0
  fi

  # No pipeline here on purpose: under `set -o pipefail` a `grep -q`/`head -1`
  # closing the pipe early makes the producer die of SIGPIPE and the whole
  # assignment report failure (the same trap documented in install-linux-pkgs.sh).
  major="$(awk 'match($0, /later than [0-9]+/) {
                  print substr($0, RSTART + 11, RLENGTH - 11); exit }' "$log_file")"
  if [ -z "$major" ]; then
    err "nvcc cannot compile a trivial kernel, and not because of the host compiler:"
    awk 'NR <= 10 { print "    " $0 }' "$log_file" >&2
    rm -rf "$tmp"; return 1
  fi

  log "nvcc ($(cuda_release)) rejects the default host compiler — it supports g++ up to $major."
  cand="g++-$major"
  if ! command -v "$cand" >/dev/null 2>&1; then
    pkg="$(_cuda_hostcc_pkg "$major")"
    if [ -z "$pkg" ] || ! pkg_available "$pkg"; then
      err "no g++-$major on this box and none packaged for $PKG_MGR."
      err "Install a g++ $major (or older) and re-run, or set MATRIX_CUDA_HOST_CXX to one."
      rm -rf "$tmp"; return 1
    fi
    # raw= hands ensure_pkgs a literal package name — the logical-name table
    # cannot enumerate every gcc version a CUDA release might ask for.
    ensure_pkgs "raw=$pkg" || { rm -rf "$tmp"; return 1; }
  fi
  command -v "$cand" >/dev/null 2>&1 || {
    err "$cand still not on PATH after the install — cannot build CUDA."
    rm -rf "$tmp"; return 1
  }

  if "$CUDA_NVCC" -ccbin "$(command -v "$cand")" -c "$src" -o "$tmp/probe.o" >"$log_file" 2>&1; then
    CUDA_HOST_CXX="$(command -v "$cand")"
    log "CUDA host compiler: $CUDA_HOST_CXX ✓"
    rm -rf "$tmp"; return 0
  fi
  err "nvcc still cannot compile with $cand:"
  awk 'NR <= 10 { print "    " $0 }' "$log_file" >&2
  rm -rf "$tmp"; return 1
}

# ── the stage ────────────────────────────────────────────────────────────────
# Returns 0 only when CUDA_NVCC (and, where needed, CUDA_HOST_CXX) are usable —
# i.e. only when llama.cpp can actually be built with -DGGML_CUDA=ON.
ensure_cuda() {
  detect_gpu_vendor
  case "$GPU_VENDOR" in
    none)
      log "no GPU device nodes (/dev/nvidiactl, /dev/kfd) — llama.cpp will be CPU-only."
      return 1 ;;
    amd)
      warn "AMD GPU detected (/dev/kfd). This installer builds CUDA only, so llama.cpp"
      warn "  will be CPU-only here. For ROCm, rebuild by hand with -DGGML_HIP=ON."
      return 1 ;;
  esac

  local desc=""
  desc="$(nvidia-smi --query-gpu=name,driver_version --format=csv,noheader 2>/dev/null | tr '\n' ';')" || true
  log "NVIDIA GPU detected${desc:+: ${desc%;}}"

  if [ -n "${MATRIX_CUDA_HOST_CXX:-}" ]; then
    log "CUDA host compiler pinned by MATRIX_CUDA_HOST_CXX=$MATRIX_CUDA_HOST_CXX"
  fi

  if find_nvcc; then
    log "CUDA toolkit: $CUDA_NVCC (release $(cuda_release)) ✓"
  else
    local pkg; pkg="$(pkgs_for cuda)"
    if [ -z "$pkg" ] || ! pkg_available "$pkg"; then
      warn "no CUDA toolkit installed, and none packaged for $PKG_MGR on this release."
      hint ""
      hint "    Install NVIDIA's own toolkit for this distro, then re-run:"
      hint "      https://developer.nvidia.com/cuda-downloads"
      hint ""
      return 1
    fi
    # Phrased as the fact, not the action: under --check-only ASSUME_YES is off
    # and ensure_pkgs only prints the command, so "installing…" would be a lie.
    log "no nvcc on this box — the distro package '$pkg' provides it (multi-GB download)."
    ensure_pkgs cuda || return 1
    find_nvcc || { err "'$pkg' installed but no nvcc appeared on PATH or under /usr/local/cuda*."; return 1; }
    log "CUDA toolkit: $CUDA_NVCC (release $(cuda_release)) ✓"
  fi

  detect_cuda_arch

  # An explicit pin skips the probe entirely — it is the escape hatch for a host
  # compiler this logic cannot find (a module load, a non-gcc toolchain).
  if [ -n "${MATRIX_CUDA_HOST_CXX:-}" ]; then
    CUDA_HOST_CXX="$MATRIX_CUDA_HOST_CXX"
    return 0
  fi
  cuda_host_compiler || {
    warn "CUDA is installed but unusable with this box's compilers — building CPU-only."
    CUDA_NVCC=""
    return 1
  }
  return 0
}

# Stage 5/9 of install-linux.sh, moved here (beside the helpers it drives) to keep
# that script under the size limit. Globals in, globals out — no `local`.
stage_cuda() {
  # Runs before the builds for the same reason as the tree: it may need sudo and a
  # multi-GB download, and both are better discovered now than after npm.
  #
  # Never fatal. The C++ stack, the UI and the sidecars are all GPU-independent —
  # only llama.cpp's backend is at stake, and a CPU-only one still serves every
  # agent. So a failure here downgrades stage 7 loudly instead of aborting.
  if [ "$DO_CUDA" -eq 0 ]; then
    log "--no-cuda: skipping GPU detection — llama.cpp will be built CPU-only."
  elif [ "$CHECK_ONLY" -eq 1 ]; then
    # Same trick as the stages above: report the commands, install nothing.
    _prev_yes="$ASSUME_YES"; ASSUME_YES=0
    if ensure_cuda; then
      CUDA_OK=1
    else
      log "  (a CUDA gap is NOT a preflight failure — the install just builds llama.cpp for CPU.)"
    fi
    ASSUME_YES="$_prev_yes"
  else
    if ensure_cuda; then
      CUDA_OK=1
      log "GPU build enabled: llama.cpp will be configured with -DGGML_CUDA=ON ✓"
    else
      warn "no usable CUDA — llama.cpp will be CPU-only on this box."
    fi
  fi

  if [ "$CHECK_ONLY" -eq 1 ]; then
    if [ "$PREFLIGHT_FAIL" -eq 1 ]; then
      err "--check-only: preflight FAILED — resolve the items above, then re-run with --yes."
      exit 1
    fi
    log "--check-only: preflight passed, nothing installed or built."
    exit 0
  fi
}
