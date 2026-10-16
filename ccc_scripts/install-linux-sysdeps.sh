#!/usr/bin/env bash
# install-linux-sysdeps.sh — build + runtime system packages for the Linux
# from-source installer. Sourced by install-linux.sh AFTER install-linux-pkgs.sh
# (it uses log/warn/err/hint and the pkg helpers from there); not meant to run
# alone. Split out of install-linux.sh for size.
#
# Exports: need, stage_system_packages — stage 3/9. It reads CHECK_ONLY,
# ASSUME_YES, PY_MODE and PY, and appends to MISSING / sets PROM_OK as GLOBALS
# (no `local`). Its `exit 1`s end the installer.

# Record a missing prerequisite: need <command> <package>.
need() { command -v "$1" >/dev/null 2>&1 || MISSING+=("$2"); }

stage_system_packages() {
  need c++         toolchain
  need cmake       cmake
  need git         git
  need curl        curl
  need pkg-config  pkgconfig
  [ "$DO_PYTHON" -eq 1 ] && need "$PY" python

  # Debian/Ubuntu ship python3 WITHOUT ensurepip/venv (split into python3-venv), so
  # `command -v python3` is not enough: `python3 -m venv` then dies at stage 5, after
  # the expensive npm + C++ build. Catch it here instead. Only the venv path cares —
  # a conda env brings its own interpreter and pip.
  if [ "$PY_MODE" = venv ] && command -v "$PY" >/dev/null 2>&1; then
    if ! "$PY" -c 'import ensurepip, venv' >/dev/null 2>&1; then
      log "$PY found but 'venv'/'ensurepip' are missing — needs the python3-venv package."
      MISSING+=(python)
    fi
  fi

  # Library headers are probed through pkg-config, matching build_cpp_binaries.sh.
  pkg-config --exists libpq  2>/dev/null || MISSING+=(libpq)

  PROM_OK=0
  if pkg-config --exists prometheus-cpp-core 2>/dev/null \
     || pkg-config --exists libprometheus-cpp-core 2>/dev/null; then
    PROM_OK=1
  fi

  if [ "${#MISSING[@]}" -gt 0 ]; then
    log "missing build prerequisites: ${MISSING[*]}"
    if [ "$CHECK_ONLY" -eq 1 ]; then
      # report the command, never run it — a bash function assignment prefix would
      # leak back into the caller, so flip the flag explicitly and restore it.
      _prev_yes="$ASSUME_YES"; ASSUME_YES=0
      ensure_pkgs "${MISSING[@]}" || PREFLIGHT_FAIL=1
      ASSUME_YES="$_prev_yes"
    else
      ensure_pkgs "${MISSING[@]}" || exit 1
    fi
  else
    log "system build prerequisites present ✓"
  fi

  # Re-verify venv AFTER the install — failing here costs seconds, failing at stage 5
  # costs the whole npm + C++ build.
  if [ "$PY_MODE" = venv ] && [ "$CHECK_ONLY" -eq 0 ]; then
    "$PY" -c 'import ensurepip, venv' >/dev/null 2>&1 || {
      err "'$PY -m venv' still unusable after the package install — install python3-venv by hand,"
      err "or activate a conda env (then no venv is used at all), or re-run with --no-python."
      exit 1
    }
  fi

  # prometheus-cpp is OPTIONAL, never fatal: when no installed copy is found the
  # CMake build fetches and compiles it in-tree (pinned, no sudo). Installing the
  # distro package just skips that extra couple of minutes.
  #
  # The package name is probed rather than assumed — prometheus-cpp-dev exists on
  # Debian 13 / Ubuntu 24.04+ but not on older releases, and handing apt-get an
  # unknown package would abort the whole install.
  if [ "$PROM_OK" -eq 1 ]; then
    log "prometheus-cpp ✓ (installed)"
  else
    PROM_PKG="$(pkgs_for prometheus)"
    if [ -n "$PROM_PKG" ] && pkg_available "$PROM_PKG"; then
      if [ "$CHECK_ONLY" -eq 1 ]; then
        log "prometheus-cpp not installed — '$PROM_PKG' is available and would be installed."
      else
        log "prometheus-cpp not installed — installing '$PROM_PKG' to skip the in-tree build."
        ensure_pkgs prometheus \
          || warn "could not install $PROM_PKG — the build will compile prometheus-cpp in-tree instead."
      fi
    else
      log "prometheus-cpp not packaged for $PKG_MGR on this release — the C++ build will"
      log "  fetch and compile it in-tree automatically. No action needed."
    fi
  fi

  # Ninja is optional — build_cpp_cmake.sh falls back to Unix Makefiles without it,
  # just more slowly across the ~110 translation units.
  command -v ninja >/dev/null 2>&1 \
    || warn "ninja not on PATH — the C++ build falls back to make (slower). Install: $(pkgs_for ninja 2>/dev/null || echo ninja-build)."

  # Docker is optional — only pgvector/RAG needs it.
  command -v docker >/dev/null 2>&1 \
    || warn "docker not on PATH — pgvector/RAG will be unavailable (brewctl up --no-index still works)."
}
