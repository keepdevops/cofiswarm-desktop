#!/usr/bin/env bash
# install-linux.sh — from-source bootstrap for Matrix Swarm on Linux (x64/arm64).
#
# Fills the INSTALL.md "Path B" gap: prereq checks, C++ build deps, native build,
# Python sidecar venv, pre-flight. For the prebuilt tarball use dist-install.sh.
#
# Usage:  bash ccc_scripts/install-linux.sh [flags]
#
# Flags:
#   --yes            install missing system packages with sudo, and Node via nvm
#                    (default: report the commands only)
#   --check-only     preflight only — never install, never build
#   --no-build       skip `npm install` + `npm run build:bin`
#   --no-python      skip the Python sidecar venv (C++-only: no orchestrate, no RAG)
#   --conda          build the conda env 'mlx-env' from environment.yml instead of
#                    a venv — required by ccc_scripts/cofiswarm-2-launch.sh
#   --python BIN     python interpreter to use (default: python3)
#   -h, --help       this help
#
# Env:
#   MATRIX_PREFIX    install tree root (default: /opt/matrix, which is already
#                    the built-in Linux model dir — no override needed there)
#   MATRIX_NODE_VERSION  Node major to install via nvm (default: 22 LTS)
#   NODE_MAJOR_MIN       lowest Node major accepted as already-good (default: 22)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=./install-linux-pkgs.sh
source "$(dirname "$0")/install-linux-pkgs.sh"
# shellcheck source=./install-linux-tree.sh
source "$(dirname "$0")/install-linux-tree.sh"
# shellcheck source=./install-linux-node.sh
source "$(dirname "$0")/install-linux-node.sh"

ASSUME_YES=0; CHECK_ONLY=0; DO_BUILD=1; DO_PYTHON=1; USE_CONDA=0; PY=python3
MISSING=()
PREFLIGHT_FAIL=0

# Under --check-only a missing prerequisite is recorded and the preflight keeps
# going (so ONE run reports everything); otherwise it is fatal immediately.
gate_fail() { PREFLIGHT_FAIL=1; [ "$CHECK_ONLY" -eq 1 ] || exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --yes|-y)     ASSUME_YES=1 ;;
    --check-only) CHECK_ONLY=1 ;;
    --no-build)   DO_BUILD=0 ;;
    --no-python)  DO_PYTHON=0 ;;
    --conda)      USE_CONDA=1 ;;
    --python)     shift; PY="${1:?--python needs an interpreter}" ;;
    -h|--help)    sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) err "unknown flag: $1"; exit 2 ;;
  esac
  shift
done
export ASSUME_YES

# ── 1/7  Platform gate ───────────────────────────────────────────────────────
[ "$(uname -s)" = "Linux" ] || { err "this installer is Linux-only (found $(uname -s)). On macOS use: npm install && npm run build:bin"; exit 1; }
case "$(uname -m)" in
  x86_64|aarch64|arm64) : ;;
  *) err "unsupported arch $(uname -m) — need x86_64 or aarch64."; exit 1 ;;
esac
log "platform Linux/$(uname -m) ✓   repo root: $ROOT"
detect_pkg_mgr || exit 1

# ── 2/7  Node.js ─────────────────────────────────────────────────────────────
# Distro nodejs is routinely EOL (apt still ships Node 18 on several releases),
# so this installs a pinned Node via nvm rather than through the package manager
# — see install-linux-node.sh for why nvm and why 22.
#
# Same --check-only trick as the package and tree stages below: report the exact
# commands, install nothing. A function-call assignment prefix would leak the
# flag back into the caller, so flip it explicitly and restore it.
if [ "$CHECK_ONLY" -eq 1 ]; then
  _prev_yes="$ASSUME_YES"; ASSUME_YES=0
  ensure_node || gate_fail
  ASSUME_YES="$_prev_yes"
else
  ensure_node || gate_fail
  # Pinned for every later `nvm use` in this repo. Best-effort: a read-only
  # checkout must not fail an install that has otherwise succeeded.
  write_nvmrc "$ROOT/.nvmrc" || warn "could not write .nvmrc — continuing."
fi

# ── 3/7  Build + runtime system packages ─────────────────────────────────────
need() { command -v "$1" >/dev/null 2>&1 || MISSING+=("$2"); }
need c++         toolchain
need cmake       cmake
need git         git
need curl        curl
need pkg-config  pkgconfig
[ "$DO_PYTHON" -eq 1 ] && need "$PY" python

# Debian/Ubuntu ship python3 WITHOUT ensurepip/venv (split into python3-venv), so
# `command -v python3` is not enough: `python3 -m venv` then dies at stage 5, after
# the expensive npm + C++ build. Catch it here instead.
if [ "$DO_PYTHON" -eq 1 ] && [ "$USE_CONDA" -eq 0 ] && command -v "$PY" >/dev/null 2>&1; then
  if ! "$PY" -c 'import ensurepip, venv' >/dev/null 2>&1; then
    log "$PY found but 'venv'/'ensurepip' are missing — needs the python3-venv package."
    MISSING+=(python)
  fi
fi

# Library headers are probed through pkg-config, matching build_cpp_binaries.sh.
pkg-config --exists libpq  2>/dev/null || MISSING+=(libpq)
pkg-config --exists libzmq 2>/dev/null || MISSING+=(libzmq)

# cppzmq (zmq.hpp) must be probed as a HEADER, not via pkg-config: `pkg-config
# --exists libzmq` describes the C library and succeeds even when the C++ binding
# is absent. On Debian/Ubuntu zmq.hpp ships in cppzmq-dev, a mere Recommends of
# libzmq3-dev — so a --no-install-recommends box passes every pkg-config probe
# and then fails the coordinator build. Probe the real header.
_cppzmq_found=0
for _d in /usr/include /usr/local/include $(pkg-config --variable=includedir libzmq 2>/dev/null); do
  [ -f "$_d/zmq.hpp" ] && { _cppzmq_found=1; break; }
done
[ "$_cppzmq_found" -eq 1 ] || MISSING+=(cppzmq)
unset _cppzmq_found _d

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
if [ "$DO_PYTHON" -eq 1 ] && [ "$USE_CONDA" -eq 0 ] && [ "$CHECK_ONLY" -eq 0 ]; then
  "$PY" -c 'import ensurepip, venv' >/dev/null 2>&1 || {
    err "'$PY -m venv' still unusable after the package install — install python3-venv by hand,"
    err "or re-run with --conda (conda env) or --no-python (C++-only)."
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

# ── 4/7  On-disk install tree ────────────────────────────────────────────────
# Created BEFORE the expensive npm + C++ build: it needs sudo, and discovering a
# permissions problem after a ten-minute build wastes the whole run.
if [ "$CHECK_ONLY" -eq 1 ]; then
  # Same trick as the package stage — report the command, never run it. A
  # function-call assignment prefix would leak back into the caller, so flip the
  # flag explicitly and restore it.
  _prev_yes="$ASSUME_YES"; ASSUME_YES=0
  create_install_tree || PREFLIGHT_FAIL=1
  ASSUME_YES="$_prev_yes"
else
  create_install_tree || exit 1
  write_env_local "$ROOT/ccc_scripts/matrix-env.local.sh" || exit 1
fi

if [ "$CHECK_ONLY" -eq 1 ]; then
  if [ "$PREFLIGHT_FAIL" -eq 1 ]; then
    err "--check-only: preflight FAILED — resolve the items above, then re-run with --yes."
    exit 1
  fi
  log "--check-only: preflight passed, nothing installed or built."
  exit 0
fi

# ── 5/7  Node deps + native binaries ─────────────────────────────────────────
if [ "$DO_BUILD" -eq 1 ]; then
  log "installing Node dependencies (npm install)…"
  ( cd "$ROOT" && npm install ) || { err "npm install failed — see the output above."; exit 1; }

  log "building C++ coordinator + proxy (npm run build:bin)…"
  ( cd "$ROOT" && npm run build:bin ) \
    || { err "C++ build failed. Check that libpq/libzmq/prometheus-cpp dev headers are visible to pkg-config."; exit 1; }

  # "file exists and is executable" is NOT enough: a working tree synced from a
  # Mac can already carry Mach-O 'coordinator'/'proxy' at the repo root, so a
  # build that silently produced nothing would still pass. Require a Linux ELF.
  for b in coordinator proxy; do
    found=""
    for cand in "$ROOT/$b" "$ROOT/bin/$b"; do
      [ -x "$cand" ] || continue
      if [ "$(head -c 4 "$cand" | tr -d '\0')" = "$(printf '\177ELF')" ]; then
        found="$cand"; break
      fi
      warn "$cand exists but is not a Linux ELF binary (stale build from another OS?)"
    done
    [ -n "$found" ] \
      || { err "build reported success but no Linux ELF '$b' was produced — aborting."; exit 1; }
  done
  log "native binaries built ✓"
else
  log "--no-build: skipping npm install + build:bin."
fi

# ── 6/7  Python sidecar venv ─────────────────────────────────────────────────
# requirements.txt carries PEP 508 markers on mlx / mlx-lm, so pip resolves them
# away here — no stripped copy needed. The sidecars run fine without them (the
# MLX embedder and MLX backends stay unavailable — use the hash embedder).
if [ "$DO_PYTHON" -eq 1 ] && [ "$USE_CONDA" -eq 1 ]; then
  # environment-linux.yml is committed, not derived: it is environment.yml minus
  # the 'apple' channel and the mlx pip block. It used to be generated here by an
  # awk script that keyed on exact indentation inside the pip: block — a reformat
  # of environment.yml would have silently produced a half-stripped env.
  ENVYML_LINUX="$ROOT/environment-linux.yml"
  [ -f "$ENVYML_LINUX" ] || { err "missing $ENVYML_LINUX — incomplete checkout?"; exit 1; }

  CONDA_BIN=""
  for c in mamba conda micromamba; do
    command -v "$c" >/dev/null 2>&1 && { CONDA_BIN="$c"; break; }
  done
  [ -n "$CONDA_BIN" ] || { err "--conda given but no mamba/conda/micromamba on PATH. Install Miniforge, or drop --conda to use a venv."; exit 1; }

  # Both invariants are load-bearing, so assert them rather than trusting the file.
  grep -q '^name:[[:space:]]*mlx-env' "$ENVYML_LINUX" \
    || { err "$ENVYML_LINUX lacks 'name: mlx-env' — cofiswarm-2-launch.sh would reject the env."; exit 1; }
  if grep -qE '^[[:space:]]*-[[:space:]]*mlx([-_][a-z]+)*[[:space:]]*$' "$ENVYML_LINUX"; then
    err "$ENVYML_LINUX still lists an mlx package — those are Apple-Silicon only and will not solve on Linux."
    exit 1
  fi

  log "creating conda env 'mlx-env' with $CONDA_BIN (this takes several minutes)…"
  "$CONDA_BIN" env create -y -f "$ENVYML_LINUX" 2>/dev/null \
    || "$CONDA_BIN" env create -f "$ENVYML_LINUX" \
    || { err "conda env create failed — if 'mlx-env' already exists, update it: $CONDA_BIN env update -f $ENVYML_LINUX"; exit 1; }
  log "conda env 'mlx-env' ready ✓ — activate it before ./ccc_scripts/cofiswarm-2-launch.sh"

elif [ "$DO_PYTHON" -eq 1 ]; then
  REQ="$ROOT/ccc_inf/orchestration/requirements.txt"
  [ -f "$REQ" ] || { err "missing $REQ — incomplete checkout?"; exit 1; }

  # Guard the marker contract. If an mlx pin ever loses its marker, pip would try
  # to build an Apple-Silicon-only wheel here and fail deep inside stage 5 — with
  # a resolver error that says nothing about the real cause. Catch it up front.
  if grep -qE '^[[:space:]]*mlx(-lm)?[[:space:]]*[=<>!~]' "$REQ" \
     && ! grep -qE '^[[:space:]]*mlx[[:space:]]*[=<>!~][^;]*;.*sys_platform' "$REQ"; then
    err "$REQ pins mlx without a PEP 508 environment marker — it cannot install on Linux."
    err "Expected:  mlx==<ver>; sys_platform == \"darwin\" and platform_machine == \"arm64\""
    exit 1
  fi

  log "creating venv at $ROOT/.venv …"
  "$PY" -m venv "$ROOT/.venv" \
    || { err "venv creation failed — install the python3-venv package for your distro."; exit 1; }
  "$ROOT/.venv/bin/pip" install --upgrade pip >/dev/null \
    || warn "pip self-upgrade failed — continuing with the bundled pip."
  "$ROOT/.venv/bin/pip" install -r "$REQ" \
    || { err "sidecar dependency install failed — re-run with --no-python for a C++-only install."; exit 1; }
  log "Python sidecars ready ✓ (orchestrate :3003, rag-ingest :8001)"
else
  log "--no-python: skipping venv — orchestrate modes and RAG will be disabled."
fi

# ── 7/7  Pre-flight ──────────────────────────────────────────────────────────
# brewctl imports orchestration.*, so it must run under the interpreter that
# actually has the sidecar deps — not whatever python3 is on PATH.
if [ "$DO_PYTHON" -eq 1 ] && [ "$USE_CONDA" -eq 1 ]; then
  RUN_PY=("$CONDA_BIN" run -n mlx-env python)
  LAUNCH_HINT="$CONDA_BIN activate mlx-env && ./ccc_scripts/cofiswarm-2-launch.sh"
elif [ -x "$ROOT/.venv/bin/python" ]; then
  RUN_PY=("$ROOT/.venv/bin/python")
  LAUNCH_HINT="$ROOT/.venv/bin/python ccc_scripts/brewctl up --no-index"
else
  RUN_PY=("$PY")
  LAUNCH_HINT="$PY ccc_scripts/brewctl up --no-index"
fi

log "running pre-flight (brewctl check)…"
( cd "$ROOT" && "${RUN_PY[@]}" ccc_scripts/brewctl check ) \
  || warn "brewctl check reported problems (usually just: no models / no llama-server yet)."

cat <<EOF

[install-linux] done. Next steps:

  1. Build llama.cpp into the tree (add -DGGML_CUDA=ON for NVIDIA):
       git clone https://github.com/ggml-org/llama.cpp $MATRIX_PREFIX/llama.cpp
       cmake -S $MATRIX_PREFIX/llama.cpp -B $MATRIX_PREFIX/llama.cpp/build
       cmake --build $MATRIX_PREFIX/llama.cpp/build -j\$(nproc)
     MATRIX_LLAMA_SERVER already points at the binary this produces.
  2. Drop GGUF models into the tier the shipped configs expect (override the
     $MATRIX_PREFIX/models default with MATRIX_MODEL_DIR):
       $MATRIX_PREFIX/models/small/    gemma-2-2b-it-Q4_K_M.gguf       (scout)
       $MATRIX_PREFIX/models/medium/   Meta-Llama-3.1-8B-Instruct-...  (most agents)
       $MATRIX_PREFIX/models/large/    Qwen2.5-14B-Instruct-...        (highquality)
       $MATRIX_PREFIX/models/embed/    RAG embedder
     vLLM, if you use it, installs into $MATRIX_PREFIX/vllm (x86_64 + NVIDIA).
  3. Activate your license:   node ccc_scripts/bin/matrix.mjs activate <your-license-key>
  4. Launch the stack:        $LAUNCH_HINT
  5. Open:                    http://localhost:3000   → CONFIGURE → LAUNCH SWARM

  Notes for Linux:
    * MLX backends are Apple-Silicon only — use GGUF/llama.cpp or vLLM agents here.
    * cofiswarm-2-launch.sh requires the conda env 'mlx-env' (cofiswarm-check-conda.sh
      matches CONDA_DEFAULT_ENV). A venv install cannot use it — re-run with --conda,
      or call brewctl directly as shown above.
    * The stack binds 127.0.0.1 (loopback) by default — there is no auth in front
      of the proxy or coordinator. If you need to reach the UI from another
      machine, set MATRIX_BIND_HOST=0.0.0.0 and firewall the ports.
EOF
