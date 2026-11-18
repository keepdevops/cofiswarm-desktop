#!/usr/bin/env bash
# install-linux-vllm.sh — build the vLLM backend as a self-contained module.
#
# Unlike its install-linux-*.sh siblings this one RUNS STANDALONE: vLLM is an
# optional backend, so it is deliberately not sourced by install-linux.sh and
# installing it changes nothing about an existing llama.cpp stack.
#
# What it creates, and nothing else:
#   conda env `matrix-vllm`     the interpreter the proxy spawns vLLM with
#   $MATRIX_PREFIX/vllm/        marker + resolved-path record for other scripts
#
# The env NAME is load-bearing. cpp_core/src/matrix_env.cpp:74-80 probes
#   ~/{miniforge3,mambaforge,miniconda3,anaconda3}/envs/matrix-vllm/bin/python3
#   /opt/conda/envs/matrix-vllm/bin/python3
# in that order and uses the first hit as g_env.vllm_python. Name it anything
# else and the proxy silently falls back to /usr/bin/python3, which has no vllm
# — the failure surfaces much later as an opaque spawn error.
#
# Usage:
#   bash ccc_scripts/install-linux-vllm.sh [--python 3.12] [--force] [--check]
#
# Flags:
#   --python VER  python version for the env (default: 3.12)
#   --force       recreate the env even if it already exists
#   --check       verify an existing install and exit; make no changes
#   -h, --help    this help
set -euo pipefail

log() { echo "[install-vllm] $*" >&2; }
err() { echo "[install-vllm] ERROR: $*" >&2; }

ENV_NAME="matrix-vllm"
PY_VER="3.12"
FORCE=0
CHECK_ONLY=0
MATRIX_PREFIX="${MATRIX_PREFIX:-/opt/cofiswarm-desktop}"

while [ $# -gt 0 ]; do
  case "$1" in
    --python) shift; PY_VER="${1:?--python needs a version}" ;;
    --force)  FORCE=1 ;;
    --check)  CHECK_ONLY=1 ;;
    -h|--help) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) err "unknown flag: $1"; exit 2 ;;
  esac
  shift
done

# ---------------------------------------------------------------- preflight --
# vLLM ships x86_64 CUDA wheels only. Refuse early and by name rather than let
# pip resolve to something that cannot import.
case "$(uname -s)" in
  Linux) ;;
  *) err "vLLM module is Linux-only (found $(uname -s)). The llama.cpp backend covers macOS."; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64) ;;
  *) err "vLLM CUDA wheels are x86_64-only (found $(uname -m))."; exit 1 ;;
esac

if ! command -v nvidia-smi >/dev/null 2>&1; then
  err "nvidia-smi not found — no NVIDIA driver. vLLM has no CPU fallback worth running."
  err "Use the llama.cpp backend instead (it runs CPU-only fine)."
  exit 1
fi
GPU_NAME="$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1)"
GPU_MIB="$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | head -1)"
log "GPU: ${GPU_NAME:-unknown} (${GPU_MIB:-?} MiB)"
if [ -n "${GPU_MIB:-}" ] && [ "$GPU_MIB" -lt 8000 ]; then
  log "WARNING: under 8 GB of VRAM — even a 4-bit 7B will be a tight fit."
fi

# conda is required: the probe list in matrix_env.cpp is conda-shaped, so a bare
# venv elsewhere would not be discovered no matter how correct it is.
CONDA_BIN=""
for c in "${CONDA_EXE:-}" "$HOME/miniconda3/bin/conda" "$HOME/miniforge3/bin/conda" \
         "$HOME/mambaforge/bin/conda" "$HOME/anaconda3/bin/conda" /opt/conda/bin/conda; do
  [ -n "$c" ] && [ -x "$c" ] && { CONDA_BIN="$c"; break; }
done
if [ -z "$CONDA_BIN" ]; then
  err "no conda found. Looked at \$CONDA_EXE and the standard prefixes."
  err "matrix_env.cpp only discovers conda-shaped paths, so a plain venv will not be found."
  exit 1
fi
CONDA_ROOT="$(dirname "$(dirname "$CONDA_BIN")")"
ENV_PREFIX="$CONDA_ROOT/envs/$ENV_NAME"
ENV_PY="$ENV_PREFIX/bin/python3"
log "conda: $CONDA_BIN"
log "target env: $ENV_PREFIX"

# ------------------------------------------------------------------- verify --
# Print what the proxy will actually resolve, not what we hope it resolves.
verify_install() {
  local py="$1"
  [ -x "$py" ] || { err "interpreter missing: $py"; return 1; }
  "$py" - <<'PY'
import sys
ok = True
try:
    import vllm
    print(f"[install-vllm]   vllm  {vllm.__version__}")
except Exception as e:                      # noqa: BLE001 - report, never mask
    print(f"[install-vllm]   vllm  IMPORT FAILED: {e}"); ok = False
try:
    import torch
    print(f"[install-vllm]   torch {torch.__version__}  cuda_built={torch.version.cuda}")
    if torch.cuda.is_available():
        cap = torch.cuda.get_device_capability(0)
        print(f"[install-vllm]   cuda  available, device 0 = "
              f"{torch.cuda.get_device_name(0)} sm_{cap[0]}{cap[1]}")
        if cap[0] < 7:
            print("[install-vllm]   WARNING: sm_%d%d is below vLLM's sm_70 floor" % cap)
    else:
        print("[install-vllm]   cuda  NOT AVAILABLE to torch"); ok = False
except Exception as e:                      # noqa: BLE001
    print(f"[install-vllm]   torch IMPORT FAILED: {e}"); ok = False
sys.exit(0 if ok else 1)
PY
}

if [ "$CHECK_ONLY" -eq 1 ]; then
  log "checking existing install (no changes will be made)"
  if verify_install "$ENV_PY"; then
    log "OK — proxy will use MATRIX_VLLM_PYTHON=$ENV_PY"
    exit 0
  fi
  err "verification failed. Re-run without --check to install, or with --force to rebuild."
  exit 1
fi

# ------------------------------------------------------------------ install --
if [ -d "$ENV_PREFIX" ] && [ "$FORCE" -eq 0 ]; then
  log "env already exists — verifying rather than reinstalling (use --force to rebuild)"
  if verify_install "$ENV_PY"; then
    log "OK — nothing to do."
  else
    err "existing env is broken. Re-run with --force to recreate it."
    exit 1
  fi
else
  [ "$FORCE" -eq 1 ] && [ -d "$ENV_PREFIX" ] && {
    log "--force: removing $ENV_PREFIX"
    "$CONDA_BIN" env remove -y -n "$ENV_NAME" >/dev/null 2>&1 || rm -rf "$ENV_PREFIX"
  }
  log "creating conda env $ENV_NAME (python $PY_VER) — this takes a minute"
  "$CONDA_BIN" create -y -n "$ENV_NAME" "python=$PY_VER" >&2 \
    || { err "conda create failed"; exit 1; }

  log "installing vllm (pulls torch + CUDA runtime, several GB — be patient)"
  "$ENV_PY" -m pip install --upgrade pip >&2 || { err "pip self-upgrade failed"; exit 1; }
  "$ENV_PY" -m pip install vllm >&2 || {
    err "pip install vllm failed — see the output above."
    err "Common cause: a python version vLLM has no wheel for. Try --python 3.12."
    exit 1
  }

  log "verifying:"
  verify_install "$ENV_PY" || { err "install completed but verification failed."; exit 1; }
fi

# Record the resolved interpreter where the model fetcher and any operator can
# read it without re-deriving the conda probe order.
if mkdir -p "$MATRIX_PREFIX/vllm" 2>/dev/null; then
  printf '%s\n' "$ENV_PY" > "$MATRIX_PREFIX/vllm/python-path" 2>/dev/null \
    && log "recorded interpreter -> $MATRIX_PREFIX/vllm/python-path"
else
  log "note: could not write $MATRIX_PREFIX/vllm (not fatal; nothing depends on it)"
fi

# FlashInfer JITs a sampling kernel at engine start with the nvcc on PATH. If
# that toolkit is older than torch's CUDA, the build fails on FlashInfer's
# bundled CCCL headers and the engine aborts with a message that looks like an
# OOM. cofiswarm-2-launch.sh exports VLLM_USE_FLASHINFER_SAMPLER=0 to avoid it;
# say so here so the mismatch is visible at install time, not at first launch.
TORCH_CUDA="$("$ENV_PY" -c 'import torch;print(torch.version.cuda or "")' 2>/dev/null || echo "")"
SYS_NVCC="$(command -v nvcc >/dev/null 2>&1 && nvcc --version 2>/dev/null \
            | sed -n 's/.*release \([0-9][0-9]*\)\..*/\1/p' | head -1 || echo "")"
if [ -n "$TORCH_CUDA" ] && [ -n "$SYS_NVCC" ] \
   && [ "${TORCH_CUDA%%.*}" != "$SYS_NVCC" ]; then
  log "NOTE: system nvcc is CUDA $SYS_NVCC but torch was built against CUDA ${TORCH_CUDA%%.*}."
  log "      FlashInfer's runtime JIT would fail on that mismatch, so the launcher"
  log "      exports VLLM_USE_FLASHINFER_SAMPLER=0. No action needed."
elif [ -z "$SYS_NVCC" ]; then
  log "NOTE: no system nvcc. FlashInfer's runtime JIT cannot run, so the launcher"
  log "      exports VLLM_USE_FLASHINFER_SAMPLER=0. No action needed."
fi

cat >&2 <<EOF
[install-vllm] done.

  interpreter : $ENV_PY
  discovery   : automatic — matrix_env.cpp probes envs/$ENV_NAME by name.
                Set MATRIX_VLLM_PYTHON only to override it.

Next:
  1. fetch weights   bash ccc_scripts/vllm-models.sh
  2. make a profile  DATA/config/rosters/README.md (vLLM placement example)
  3. run it          ./ccc_scripts/cofiswarm-2-launch.sh --profile NAME

Nothing above touches the llama.cpp backend, mlx-env, or the existing rosters.
EOF
