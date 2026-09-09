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
#   --model KEY   a key from the table below, or a raw HuggingFace repo id
#   --list        show the known models and exit
#   --dest DIR    override the destination root (default: $MATRIX_MODEL_DIR/vllm)
#   -h, --help    this help
set -euo pipefail

log() { echo "[vllm-models] $*" >&2; }
err() { echo "[vllm-models] ERROR: $*" >&2; }

MODEL_DIR="${MATRIX_MODEL_DIR:-/opt/matrix/models}"
DEST_ROOT="$MODEL_DIR/vllm"
MODEL_KEY="coder7b"

# key | HF repo | approx GB | note. AWQ 4-bit throughout: an fp16 7B is ~15 GB
# and will not co-exist with anything on a 12 GB card.
known_models() {
  cat <<'EOF'
coder7b   Qwen/Qwen2.5-Coder-7B-Instruct-AWQ          5.5  code-specialised, default
chat7b    Qwen/Qwen2.5-7B-Instruct-AWQ                5.5  general purpose
small3b   Qwen/Qwen2.5-3B-Instruct-AWQ                2.3  fast tier / low VRAM
coder14b  Qwen/Qwen2.5-Coder-14B-Instruct-AWQ          9.5  needs ~11 GB free at gmu 0.95
llama3b   casperhansen/llama-3.2-3b-instruct-awq      2.0  safetensors match for the 12gb GGUF roster
llama1b   casperhansen/llama-3.2-1b-instruct-awq      0.9  safetensors match for foreman's GGUF model
EOF
}

resolve_repo() {
  local key="$1" k repo rest
  while read -r k repo rest; do
    [ "$k" = "$key" ] && { echo "$repo"; return 0; }
  done < <(known_models)
  # Not a known key: accept a raw repo id, but only if it looks like one.
  case "$key" in
    */*) echo "$key"; return 0 ;;
    *) return 1 ;;
  esac
}

while [ $# -gt 0 ]; do
  case "$1" in
    --model) shift; MODEL_KEY="${1:?--model needs a key or repo id}" ;;
    --dest)  shift; DEST_ROOT="${1:?--dest needs a directory}" ;;
    --list)
      printf '%-10s %-38s %-5s %s\n' KEY REPO GB NOTE
      known_models | while read -r k r g n; do printf '%-10s %-38s %-5s %s\n' "$k" "$r" "$g" "$n"; done
      exit 0 ;;
    -h|--help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) err "unknown flag: $1"; exit 2 ;;
  esac
  shift
done

REPO="$(resolve_repo "$MODEL_KEY")" || {
  err "unknown model key '$MODEL_KEY' and it is not a <user>/<repo> id."
  err "Run with --list to see the known keys."
  exit 2
}
DEST="$DEST_ROOT/$(basename "$REPO")"

# The downloader lives in the vLLM env, not the system python: huggingface_hub
# arrives as a vllm dependency, so there is nothing extra to install and no risk
# of writing into mlx-env.
VLLM_PY=""
if [ -r "${MATRIX_PREFIX:-/opt/matrix}/vllm/python-path" ]; then
  VLLM_PY="$(cat "${MATRIX_PREFIX:-/opt/matrix}/vllm/python-path")"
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
