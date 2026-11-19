#!/usr/bin/env bash
# mlx-models.sh — fetch MLX model directories for the mlx backend (Apple Silicon).
#
# MLX loads a directory of safetensors + config + tokenizer, never a .gguf:
# proxy_validate.cpp rejects a .gguf path with "MLX model directory not found".
# So these live where the proxy scan finds MLX models, apart from the GGUF tiers:
#
#   $MATRIX_MODEL_DIR/MLX/MLX/<model-dir>/  <- here
#   $MATRIX_MODEL_DIR/{small,medium,large}/ <- GGUF, untouched
#
# Usage:
#   bash ccc_scripts/mlx-models.sh [--model KEY|REPO]... [--all] [--list] [--dest DIR]
#
# Flags:
#   --model KEY   a catalogue id (see --list) or a raw HuggingFace repo id; repeatable.
#                 Without it, every mlx entry marked "default": true is fetched.
#   --all         every mlx entry in the catalogue
#   --list        show the known models and exit
#   --dest DIR    override the destination root (default: $MATRIX_MODEL_DIR/MLX/MLX)
#   -h, --help    this help
set -euo pipefail

log() { echo "[mlx-models] $*" >&2; }
err() { echo "[mlx-models] ERROR: $*" >&2; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=model-dir.sh
. "$SCRIPT_DIR/model-dir.sh"
# shellcheck source=mlx-env.sh
. "$SCRIPT_DIR/mlx-env.sh"
DEST_ROOT="$(default_model_dir)/MLX/MLX"
CATALOG=(python3 -I "$SCRIPT_DIR/model_catalog.py")
KEYS=()
ALL=0

while [ $# -gt 0 ]; do
  case "$1" in
    --model) shift; KEYS+=("${1:?--model needs a key or repo id}") ;;
    --all)   ALL=1 ;;
    --dest)  shift; DEST_ROOT="${1:?--dest needs a directory}" ;;
    --list)  exec "${CATALOG[@]}" list --backend mlx ;;
    -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) err "unknown flag: $1"; exit 2 ;;
  esac
  shift
done

# Same refusal as mlx_unsupported_reason() in swarm_profiles.py: MLX runs only
# on Apple Silicon, so weights fetched anywhere else could never load.
if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  err "MLX needs Apple Silicon (this host is $(uname -s) $(uname -m)); use vllm-models.sh or models_hf.sh."
  exit 2
fi

# Resolve the keys to repos: catalogue ids through model_catalog.py, raw
# <owner>/<repo> ids as given. model_catalog.py names the known ids on a miss.
REPOS=()
CAT_KEYS=()
for k in ${KEYS[@]+"${KEYS[@]}"}; do
  case "$k" in */*) REPOS+=("$k") ;; *) CAT_KEYS+=("$k") ;; esac
done
if [ ${#KEYS[@]} -eq 0 ] || [ ${#CAT_KEYS[@]} -gt 0 ]; then
  sel=(select --backend mlx)
  for k in ${CAT_KEYS[@]+"${CAT_KEYS[@]}"}; do sel+=(--model "$k"); done
  [ "$ALL" = 1 ] && sel+=(--all)
  rows="$("${CATALOG[@]}" "${sel[@]}")" || exit 2
  while IFS=$'\t' read -r _id repo _dir; do
    [ -n "$repo" ] && REPOS+=("$repo")
  done <<< "$rows"
fi
[ ${#REPOS[@]} -gt 0 ] || { err "nothing selected: the catalogue marks no mlx entry as default; pass --model."; exit 2; }

# The interpreter, in the proxy's order (matrix_env.cpp): MATRIX_MLX_PYTHON,
# the dedicated MLX envs, then the control-plane vllm-env. First that has
# huggingface_hub wins; nothing is pip-installed behind the operator's back.
PY=""
cands=()
[ -n "${MATRIX_MLX_PYTHON:-}" ] && cands+=("$MATRIX_MLX_PYTHON")
while IFS= read -r prefix; do cands+=("$prefix/bin/python3"); done < <(mlx_env_candidates)
for root in "$HOME"/miniforge3 "$HOME"/mambaforge "$HOME"/miniconda3 "$HOME"/anaconda3; do
  cands+=("$root/envs/vllm-env/bin/python3")
done
for p in "${cands[@]}"; do
  if [ -x "$p" ] && "$p" -c "import huggingface_hub" 2>/dev/null; then PY="$p"; break; fi
done
[ -n "$PY" ] || { err "no interpreter with huggingface_hub found — run: conda activate vllm-env"; exit 1; }

mkdir -p "$DEST_ROOT" || { err "cannot create $DEST_ROOT"; exit 1; }

# The proxy's MLX pre-flight (proxy_validate.cpp) needs these three plus weights.
check_layout() {
  local d="$1" bad=0 f
  for f in config.json tokenizer.json tokenizer_config.json; do
    [ -r "$d/$f" ] || { err "  $d: missing $f"; bad=1; }
  done
  if [ ! -r "$d/model.safetensors" ] && [ ! -r "$d/model.safetensors.index.json" ]; then
    err "  $d: missing model.safetensors (or its .index.json)"; bad=1
  fi
  return "$bad"
}

failed=0
for repo in "${REPOS[@]}"; do
  dest="$DEST_ROOT/$(basename "$repo")"
  if [ -r "$dest/config.json" ]; then
    log "already present: $dest (delete it to re-download)"
  else
    # Into <dest>.partial, renamed only when complete: an interrupted download
    # never leaves a half model that the scan skips and nothing cleans up.
    log "downloading $repo -> $dest"
    rm -rf -- "$dest.partial"
    if ! "$PY" -I - "$repo" "$dest.partial" <<'PY'
import sys
from huggingface_hub import snapshot_download
repo, dest = sys.argv[1], sys.argv[2]
# Weights, config and tokenizer only; *.jinja carries newer chat templates.
snapshot_download(repo_id=repo, local_dir=dest,
                  allow_patterns=["*.json", "*.safetensors", "*.model", "*.txt", "*.py", "*.jinja"])
PY
    then
      err "download failed: $repo (partial files left in $dest.partial)"; failed=1; continue
    fi
    rm -rf -- "$dest.partial/.cache"
    mv -- "$dest.partial" "$dest" || { err "cannot move $dest.partial into place"; failed=1; continue; }
  fi
  if check_layout "$dest"; then
    log "OK  $dest ($(du -sh "$dest" 2>/dev/null | cut -f1))"
  else
    err "layout invalid — the proxy would reject $dest"; failed=1
  fi
done

[ "$failed" -eq 0 ] || exit 1
log "Point an agent at a model with \"model\": \"<dir above>\" and \"backend\": \"mlx\"."
