#!/usr/bin/env bash
# vllm-models.sh — fetch HuggingFace safetensors weights for the vLLM backend.
#
# Separate from install-linux-vllm.sh on purpose: installing the runtime and
# downloading ~5 GB of weights are different decisions, and an operator may
# already have the weights on disk.
#
# vLLM cannot read the GGUF files the llama.cpp backend uses —
# proxy_validate_vllm.cpp:60 rejects a .gguf path explicitly, and demands a
# directory holding config.json + safetensors + a tokenizer. So these live in
# their own tree and never collide with the GGUF roster:
#
#   $MATRIX_MODEL_DIR/vllm/<model-dir>/     <- here
#   $MATRIX_MODEL_DIR/{small,medium,large}/ <- GGUF, untouched
#
# Usage:
#   bash ccc_scripts/vllm-models.sh [--model KEY|REPO] [--list] [--dest DIR]
#
# Flags:
#   --model KEY   a catalogue id (see --list), or a raw HuggingFace repo id
#   --list        show the known models and exit
#   --dest DIR    override the destination root (default: $MATRIX_MODEL_DIR/vllm)
#   -h, --help    this help
set -euo pipefail

log() { echo "[vllm-models] $*" >&2; }
err() { echo "[vllm-models] ERROR: $*" >&2; }

# shellcheck source=model-dir.sh
. "$(dirname "${BASH_SOURCE[0]}")/model-dir.sh"
MODEL_DIR="$(default_model_dir)"
DEST_ROOT="$MODEL_DIR/vllm"
MODEL_KEY=""   # empty = the catalogue's "default": true vllm entry

# Known models come from DATA/config/model-catalog.json (backend "vllm"), read
# through model_catalog.py. AWQ 4-bit throughout: an fp16 7B is ~15 GB and would
# leave no room for anything else on a typical single GPU.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CATALOG=(python3 -I "$SCRIPT_DIR/model_catalog.py")

# resolve_repo KEY — catalogue id -> repo; a raw <owner>/<repo> passes through.
resolve_repo() {
  local key="$1" row
  case "$key" in
    */*) echo "$key"; return 0 ;;
  esac
  row="$("${CATALOG[@]}" select --backend vllm --model "$key")" || return 1
  echo "$row" | cut -f2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --model) shift; MODEL_KEY="${1:?--model needs a key or repo id}" ;;
    --dest)  shift; DEST_ROOT="${1:?--dest needs a directory}" ;;
    --list) exec "${CATALOG[@]}" list --backend vllm ;;
    -h|--help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) err "unknown flag: $1"; exit 2 ;;
  esac
  shift
done

if [ -z "$MODEL_KEY" ]; then
  MODEL_KEY="$("${CATALOG[@]}" select --backend vllm | head -1 | cut -f1)" || exit 2
  [ -n "$MODEL_KEY" ] || { err "the catalogue marks no vllm entry as default; pass --model."; exit 2; }
fi
# model_catalog.py has already printed the known ids on an unknown key.
REPO="$(resolve_repo "$MODEL_KEY")" || {
  err "unknown model key '$MODEL_KEY' and it is not a <user>/<repo> id."
  exit 2
}
DEST="$DEST_ROOT/$(basename "$REPO")"

# The downloader lives in the vLLM env, not the system python: huggingface_hub
# arrives as a vllm dependency, so there is nothing extra to install and no risk
# of writing into mlx-env.
VLLM_PY=""
if [ -r "${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/vllm/python-path" ]; then
  VLLM_PY="$(cat "${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/vllm/python-path")"
fi
[ -n "${MATRIX_VLLM_PYTHON:-}" ] && VLLM_PY="$MATRIX_VLLM_PYTHON"
if [ -z "$VLLM_PY" ] || [ ! -x "$VLLM_PY" ]; then
  for p in "$HOME"/miniforge3/envs/matrix-vllm/bin/python3 \
           "$HOME"/mambaforge/envs/matrix-vllm/bin/python3 \
           "$HOME"/miniconda3/envs/matrix-vllm/bin/python3 \
           "$HOME"/anaconda3/envs/matrix-vllm/bin/python3 \
           /opt/conda/envs/matrix-vllm/bin/python3; do
    [ -x "$p" ] && { VLLM_PY="$p"; break; }
  done
fi
if [ -z "$VLLM_PY" ] || [ ! -x "$VLLM_PY" ]; then
  err "no matrix-vllm interpreter found — run ccc_scripts/install-linux-vllm.sh first."
  exit 1
fi

if ! "$VLLM_PY" -c "import huggingface_hub" 2>/dev/null; then
  log "huggingface_hub missing from the vLLM env; installing it there"
  "$VLLM_PY" -m pip install huggingface_hub >&2 || { err "install failed"; exit 1; }
fi

mkdir -p "$DEST_ROOT" || { err "cannot create $DEST_ROOT"; exit 1; }

if [ -r "$DEST/config.json" ]; then
  log "already present: $DEST — nothing to do (delete it to re-download)"
else
  log "downloading $REPO"
  log "  -> $DEST"
  "$VLLM_PY" - "$REPO" "$DEST" <<'PY' || { err "download failed"; exit 1; }
import sys
from huggingface_hub import snapshot_download
repo, dest = sys.argv[1], sys.argv[2]
# allow_patterns: skip .bin duplicates when safetensors exist, and skip the
# repo's own .md/images — vLLM needs weights, config and tokenizer only.
snapshot_download(
    repo_id=repo, local_dir=dest,
    allow_patterns=["*.json", "*.safetensors", "*.model", "*.txt", "*.py"],
)
print(f"[vllm-models] snapshot complete: {dest}")
PY
fi

# Re-run the checks proxy_validate_vllm.cpp will run, here where the error can
# still say something useful.
log "validating layout (the same checks the proxy makes):"
missing=0
[ -r "$DEST/config.json" ] || { err "  missing config.json"; missing=1; }
if [ -r "$DEST/model.safetensors" ] || [ -r "$DEST/model.safetensors.index.json" ]; then
  :
else
  err "  missing model.safetensors (or its .index.json)"; missing=1
fi
if [ -r "$DEST/tokenizer.json" ] || [ -r "$DEST/tokenizer.model" ]; then
  :
else
  err "  missing tokenizer.json / tokenizer.model"; missing=1
fi
[ "$missing" -eq 0 ] || { err "layout invalid — the proxy would reject this model."; exit 1; }

MAXPOS="$("$VLLM_PY" -c "
import json,sys
try: print(json.load(open('$DEST/config.json')).get('max_position_embeddings','?'))
except Exception: print('?')
" 2>/dev/null || echo '?')"
SIZE="$(du -sh "$DEST" 2>/dev/null | cut -f1)"

cat >&2 <<EOF
[vllm-models] OK.

  model path              : $DEST
  size                    : ${SIZE:-?}
  max_position_embeddings : $MAXPOS   <- agent 'context' must not exceed this

Point a roster at it with "model": "$DEST" and "backend": "vllm".
The GGUF roster under $MODEL_DIR is untouched.
EOF
