#!/usr/bin/env bash
# models_hf.sh — fetch the GGUF roster into the model tree.
#
# Destination is MATRIX_MODEL_DIR. The built-in default is
# /opt/cofiswarm-desktop/models; the Linux installer sets this to
# /etc/opt/llama/models and creates the tier directories there.
# The tier subdirectories (small/medium/large/embed) are a contract with those
# configs — see install-linux-tree.sh MODEL_TIERS.
#
# Filenames are the UPSTREAM names, not role names. Role-prefixed filenames
# ("coder-…", "coord-…") are what caused Qwen2.5-7B-Instruct to be downloaded
# twice under two names: the same file cannot be recognised as already present
# when its identity is encoded as a job title. A model is named for what it is;
# which agent uses it is decided in the agent config.
#
# Every download is skipped when the target already exists, so re-running this
# after a partial fetch costs nothing and cannot produce duplicates.
#
# WHAT is fetched comes from DATA/config/model-catalog.json (backend "llama"),
# read through model_catalog.py — not from a table in this file. Sizes, notes
# and measured VRAM live there too.
#
# Usage:
#   bash ccc_scripts/models_hf.sh [--model ID]... [--skip ID]... [--all] [--tag TAG] [--list]
#
#   (no flags)   fetch every llama entry marked "default": true
#   --model ID   fetch only this entry (repeatable)
#   --skip ID    leave this entry out (repeatable)
#   --all        include entries marked "default": false
#   --tag TAG    fetch every entry tagged TAG (e.g. m3-36gb), default or not
#   --list       show the catalogue and exit

set -euo pipefail

# shellcheck source=model-dir.sh
. "$(dirname "${BASH_SOURCE[0]}")/model-dir.sh"
MODEL_DIR="$(default_model_dir)"
WORKDIR="${MODEL_DIR}/.tmp_download"

# Mirror. Override with MODELS_HF_BASE=https://huggingface.co if the mirror is
# slow or stale; the resolve/ paths are identical on both.
HF_BASE="${MODELS_HF_BASE:-https://hf-mirror.com}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CATALOG=(python3 -I "$SCRIPT_DIR/model_catalog.py")
TIERS=(small medium large embed)

SELECT_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --model|--skip) SELECT_ARGS+=("$1" "${2:?$1 needs a catalogue id}"); shift ;;
    --all) SELECT_ARGS+=(--all) ;;
    --tag) SELECT_ARGS+=("$1" "${2:?$1 needs a tag}"); shift ;;
    --list) exec "${CATALOG[@]}" list --backend llama ;;
    -h|--help) sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "models_hf.sh: unknown flag: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

# Read the selection before touching the disk: a bad catalogue or an unknown id
# must stop here, not after half the downloads. model_catalog.py has printed why.
SELECTION="$("${CATALOG[@]}" select --backend llama ${SELECT_ARGS[@]+"${SELECT_ARGS[@]}"})" || exit 2
if [ -z "$SELECTION" ]; then
  echo "models_hf.sh: nothing selected from the catalogue." >&2
  exit 2
fi

for t in "${TIERS[@]}"; do mkdir -p "$MODEL_DIR/$t"; done
mkdir -p "$WORKDIR"

echo "Model dir : $MODEL_DIR"
echo "Mirror    : $HF_BASE"
df -h "$MODEL_DIR" | tail -1
echo

FAILED=()
SKIPPED=0
FETCHED=0

# download_model <repo-path> <filename> <target-dir>
#
# Failure is recorded and reported at exit rather than swallowed. The previous
# version printed a "✗ Failed" line and carried on with a zero exit status,
# which is how the vision model went missing without anyone noticing.
download_model() {
  local repo_path="$1" filename="$2" target_dir="$3"
  local target="$target_dir/$filename"

  if [ -s "$target" ]; then
    echo "= present : $filename"
    SKIPPED=$((SKIPPED + 1))
    return 0
  fi

  echo "→ fetching: $filename"
  rm -f "$WORKDIR/$filename"

  if curl -L -C - --fail --retry 3 --retry-delay 4 \
       -H "User-Agent: Mozilla/5.0" \
       --progress-bar \
       -o "$WORKDIR/$filename" \
       "$HF_BASE/$repo_path"; then
    if [ -s "$WORKDIR/$filename" ]; then
      mv -f "$WORKDIR/$filename" "$target"
      echo "✓ done    : $filename"
      FETCHED=$((FETCHED + 1))
      echo
      return 0
    fi
    echo "✗ FAILED  : $filename (downloaded file is empty)" >&2
  else
    echo "✗ FAILED  : $filename (curl error)" >&2
  fi

  rm -f "$WORKDIR/$filename"
  FAILED+=("$filename")
  echo
  return 0
}

# The upstream filename can differ from the local one (Phi-4 and Granite carry a
# publisher prefix upstream); the catalogue keeps both.
while IFS=$'\t' read -r id repo remote_file file dir; do
  echo "[$dir] $id"
  download_model "$repo/resolve/main/$remote_file" "$file" "$MODEL_DIR/$dir"
done <<< "$SELECTION"

rmdir "$WORKDIR" 2>/dev/null || true

echo
echo "=== Result ==="
for t in "${TIERS[@]}"; do
  d="$MODEL_DIR/$t"
  echo "$t:"
  ls -lh "$d"/*.gguf 2>/dev/null | awk '{ printf "  %6s  %s\n", $5, $9 }' || echo "  (empty)"
done

echo
echo "fetched=$FETCHED  already-present=$SKIPPED  failed=${#FAILED[@]}"
if [ "${#FAILED[@]}" -gt 0 ]; then
  echo "FAILED downloads:" >&2
  printf '  %s\n' "${FAILED[@]}" >&2
  echo "Re-run to retry only these — existing files are skipped." >&2
  exit 1
fi
echo "Done."
