#!/usr/bin/env bash
# install-linux-pkgs.sh — distro detection + package resolution for the Linux
# from-source installer. Sourced by install-linux.sh; not meant to run alone.
#
# Exports: PKG_MGR, detect_pkg_mgr, pkgs_for, pkg_available, ensure_pkgs
#
# Policy: this library NEVER installs anything unless ASSUME_YES=1. Otherwise it
# prints the exact command and returns non-zero so the caller can fail loudly.

PKG_MGR=""
PKG_INSTALL=""

# All diagnostics go to stderr on ONE stream — mixing streams reorders the
# output under a pipe or a log file and makes errors read as unrelated.
log()  { echo "[install-linux] $*" >&2; }
warn() { echo "[install-linux] WARN: $*" >&2; }
err()  { echo "[install-linux] ERROR: $*" >&2; }
hint() { echo "$*" >&2; }

# ── distro / package-manager detection ───────────────────────────────────────
detect_pkg_mgr() {
  if   command -v apt-get >/dev/null 2>&1; then PKG_MGR=apt;    PKG_INSTALL="apt-get install -y"
  elif command -v dnf     >/dev/null 2>&1; then PKG_MGR=dnf;    PKG_INSTALL="dnf install -y"
  elif command -v pacman  >/dev/null 2>&1; then PKG_MGR=pacman; PKG_INSTALL="pacman -S --needed --noconfirm"
  elif command -v zypper  >/dev/null 2>&1; then PKG_MGR=zypper; PKG_INSTALL="zypper install -y"
  else
    err "no supported package manager found (apt-get / dnf / pacman / zypper)."
    err "install these by hand: C++17 toolchain, cmake, git, curl, pkg-config, libpq, libzmq, cppzmq (zmq.hpp), python3-venv."
    return 1
  fi
  log "package manager: $PKG_MGR"
}

# pkgs_for <logical-name> → prints the distro package name(s), empty if N/A.
# Logical names map to what build_cpp_binaries.sh actually links against.
pkgs_for() {
  case "$PKG_MGR:$1" in
    apt:toolchain)    echo "build-essential" ;;
    dnf:toolchain)    echo "gcc-c++ make" ;;
    pacman:toolchain) echo "base-devel" ;;
    zypper:toolchain) echo "gcc-c++ make" ;;

    apt:libpq)        echo "libpq-dev" ;;
    dnf:libpq)        echo "libpq-devel" ;;
    pacman:libpq)     echo "postgresql-libs" ;;
    zypper:libpq)     echo "postgresql-devel" ;;

    apt:libzmq)       echo "libzmq3-dev" ;;
    dnf:libzmq)       echo "zeromq-devel" ;;
    pacman:libzmq)    echo "zeromq" ;;
    zypper:libzmq)    echo "zeromq-devel" ;;

    # cppzmq (zmq.hpp) is a SEPARATE package from libzmq and is required by
    # zmq_event_publisher.cpp / zmq_synthesis_reducer.cpp. On Debian/Ubuntu it is
    # only a Recommends of libzmq3-dev, so --no-install-recommends installs skip
    # it and the coordinator build fails at #include <zmq.hpp>.
    apt:cppzmq)       echo "cppzmq-dev" ;;
    dnf:cppzmq)       echo "cppzmq-devel" ;;
    pacman:cppzmq)    echo "cppzmq" ;;
    zypper:cppzmq)    echo "cppzmq-devel" ;;

    apt:pkgconfig)    echo "pkg-config" ;;
    *:pkgconfig)      echo "pkgconf" ;;

    apt:python)       echo "python3 python3-venv python3-dev" ;;
    dnf:python)       echo "python3 python3-devel" ;;
    pacman:python)    echo "python" ;;
    zypper:python)    echo "python3 python3-devel" ;;

    # prometheus-cpp. Debian 13 / Ubuntu 24.04+ DO package it, as
    # 'prometheus-cpp-dev' (older releases do not) — so callers must gate this
    # name through pkg_available() rather than trusting it exists.
    # Where there is no package (older apt, Arch/AUR, openSUSE) the CMake build
    # fetches and compiles prometheus-cpp in-tree, so it is never fatal.
    apt:prometheus)   echo "prometheus-cpp-dev" ;;
    dnf:prometheus)   echo "prometheus-cpp-devel" ;;
    pacman:prometheus) echo "" ;;  # AUR only → in-tree build
    zypper:prometheus) echo "" ;;

    # CUDA toolkit (nvcc). Optional: only an NVIDIA box needs it, and only to
    # build llama.cpp with -DGGML_CUDA=ON. The distro package is often several
    # releases behind the driver — which is fine (a new driver runs old CUDA)
    # but does constrain the host compiler, so install-linux-cuda.sh probes nvcc
    # for the g++ it will accept instead of assuming the default one works.
    apt:cuda)         echo "nvidia-cuda-toolkit" ;;
    dnf:cuda)         echo "cuda-toolkit" ;;
    pacman:cuda)      echo "cuda" ;;
    zypper:cuda)      echo "cuda-toolkit" ;;

    apt:ninja)        echo "ninja-build" ;;
    dnf:ninja)        echo "ninja-build" ;;
    pacman:ninja)     echo "ninja" ;;
    zypper:ninja)     echo "ninja" ;;

    *:cmake)          echo "cmake" ;;
    *:git)            echo "git" ;;
    *:curl)           echo "curl" ;;

    # raw=<pkg> — pass a literal package name straight through, so a caller that
    # computes a name this table cannot enumerate still goes through the one
    # install policy (ASSUME_YES, sudo, apt-get update) instead of shelling out
    # its own. Used for the versioned g++ a given CUDA release demands.
    *:raw=*)          echo "${1#raw=}" ;;

    *)                echo "" ;;
  esac
}

# pkg_available <package-name> — true if THIS distro release actually offers it.
# Needed because a package can exist on a newer release and be absent on an older
# one (prometheus-cpp-dev landed in Debian 13 / Ubuntu 24.04). Passing an unknown
# name straight to the installer aborts the whole run, so probe first.
# NOTE the command substitution instead of `apt-cache policy "$p" | grep -q`.
# `grep -q` exits at the first match and closes the pipe, so apt-cache dies of
# SIGPIPE (141) — and under this script's `set -o pipefail` the pipeline then
# reports FAILURE even though the package was found. That silently made every
# probe return "not available". Keep it pipeline-free.
pkg_available() {
  local p="$1" out
  [ -n "$p" ] || return 1
  case "$PKG_MGR" in
    apt)    out="$(apt-cache policy "$p" 2>/dev/null)"
            # A name apt knows but cannot install reports "Candidate: (none)";
            # an unknown name prints nothing at all. Reject both.
            case "$out" in
              *"Candidate: (none)"*) return 1 ;;
              *"Candidate:"*)        return 0 ;;
              *)                     return 1 ;;
            esac ;;
    dnf)    dnf --quiet list --available "$p" >/dev/null 2>&1 \
              || dnf --quiet list installed "$p" >/dev/null 2>&1 ;;
    pacman) pacman -Si "$p" >/dev/null 2>&1 ;;
    zypper) zypper --quiet search --match-exact "$p" >/dev/null 2>&1 ;;
    *)      return 1 ;;
  esac
}

# ensure_pkgs <logical-name...> — install any whose package name is known.
# With ASSUME_YES=1 runs the install; otherwise prints the command and fails.
ensure_pkgs() {
  local names=() n p
  for n in "$@"; do
    p="$(pkgs_for "$n")"
    # Unquoted on purpose: pkgs_for returns a SPACE-SEPARATED list for the
    # logical names that map to several packages ("gcc-c++ make", "python3
    # python3-venv python3-dev"). Word-splitting here is what turns that string
    # into one array element per package; quoting would append it as a single
    # bogus element and hand the installer a package name with spaces in it.
    # shellcheck disable=SC2206
    [ -n "$p" ] && names+=($p)
  done
  if [ "${#names[@]}" -eq 0 ]; then
    log "nothing to install from the system package manager."
    return 0
  fi

  local sudo_cmd=""
  [ "$(id -u)" -ne 0 ] && sudo_cmd="sudo "
  local cmd="${sudo_cmd}${PKG_INSTALL} ${names[*]}"

  if [ "${ASSUME_YES:-0}" != "1" ]; then
    err "missing system packages. Run this, or re-run with --yes:"
    hint ""
    hint "    $cmd"
    hint ""
    return 1
  fi

  if [ -n "$sudo_cmd" ] && ! command -v sudo >/dev/null 2>&1; then
    err "sudo not found and not running as root — cannot install: ${names[*]}"
    return 1
  fi
  # $sudo_cmd is a command PREFIX ("sudo " or empty), not an argument — it has to
  # split into a separate word to run, and quoting it would look for a program
  # literally named "sudo apt-get".
  # shellcheck disable=SC2086
  [ "$PKG_MGR" = "apt" ] && { ${sudo_cmd}apt-get update || { err "apt-get update failed."; return 1; }; }

  log "installing: ${names[*]}"
  # $sudo_cmd and $PKG_INSTALL are unquoted for the same reason: both are
  # multi-word command strings ("sudo ", "apt-get install -y") that must split.
  # "${names[@]}" IS quoted — its elements were already split into one package
  # per element above, so re-splitting them here would only corrupt a name that
  # happened to contain whitespace or a glob character.
  # shellcheck disable=SC2086
  ${sudo_cmd}${PKG_INSTALL} "${names[@]}" || { err "package install failed: $cmd"; return 1; }
}

# ── prometheus-cpp ───────────────────────────────────────────────────────────
# There used to be a build_prometheus_cpp() here that git-cloned prometheus-cpp,
# built it, and `sudo cmake --install`ed it into /usr/local. It is gone: the CMake
# build (ccc_code/cpp/yyyyy/cmake/MatrixDeps.cmake) now fetches and compiles it
# in-tree when no installed copy is found — no sudo, no writes outside the repo,
# and the version is pinned rather than whatever HEAD happened to be.
#
# So prometheus-cpp is never a hard prerequisite. Installing the distro package
# (where one exists) is purely an optimisation that skips that in-tree build.
