#!/usr/bin/env bash
# models_hf.sh — fetch the GGUF roster into the Linux model tree.
#
# Destination is MATRIX_MODEL_DIR (default /opt/matrix/models), the same path
# ccc_config/agents/*.json reference and that install-linux-tree.sh creates.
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

set -euo pipefail

MODEL_DIR="${MATRIX_MODEL_DIR:-/opt/matrix/models}"
EMBED_DIR="$MODEL_DIR/embed"
SMALL_DIR="$MODEL_DIR/small"
MEDIUM_DIR="$MODEL_DIR/medium"
LARGE_DIR="$MODEL_DIR/large"
WORKDIR="${MODEL_DIR}/.tmp_download"

# Mirror. Override with MODELS_HF_BASE=https://huggingface.co if the mirror is
# slow or stale; the resolve/ paths are identical on both.
HF_BASE="${MODELS_HF_BASE:-https://hf-mirror.com}"

# ---------------------- CONFIGURATION -----------------------
# Named for the model, not the role. Set to false to skip.

# SMALL — routing, summarisation, fast paths
#
# Qwen2.5-Coder-0.5B — the speculative DRAFT model for the Coder-7B, same family
# and tokenizer. REQUIRED by the `balanced-spec` roster profile, whose coder7b
# group passes it as llama.cpp's --spec-draft-model; llama-server will not start
# without it. Fetched by default even though the profile is opt-in, because 507 MB
# is cheap next to the 5-8 GB models here and a missing file turns an opt-in
# profile into a failed bring-up.
#
# Measured on an RTX 3080 Ti, Coder-7B target, --spec-draft-n-max 8:
#     single request   126.8 -> 161.3 tok/s   (1.27x)
#     4 concurrent     293.7 -> 307.7 tok/s   (1.05x)
#     VRAM             6323  -> 7057 MiB      (+734)
# The gain is a single-request one; under a saturated batch the GPU is already
# busy and speculation buys almost nothing. That suits an interactive workbench,
# and it is why this is worth 734 MiB on a 12 GB card.
#
# NOT to be confused with the Python `speculative` orchestrate mode, which
# compares two free generations and cannot work — see modes/speculative.py.
# llama.cpp does the real thing in-process: the target scores the draft's tokens
# in one forward pass rather than generating its own.
DOWNLOAD_QWEN25_CODER_05B=true
DOWNLOAD_LLAMA32_1B=true
DOWNLOAD_LLAMA32_3B=true
DOWNLOAD_PHI4_MINI=true

# MEDIUM — the working tier
DOWNLOAD_LLAMA31_8B=true
DOWNLOAD_QWEN25_7B=true
DOWNLOAD_QWEN25_CODER_7B=true
DOWNLOAD_QWEN25_MATH_7B=true
DOWNLOAD_GRANITE_8B=true
DOWNLOAD_DEEPSEEK_LLAMA_8B=true

# LARGE — 8.4 GB each; will not fit a 12 GB card fully offloaded.
# Reachable via per-agent "gpu_layers" partial offload or CPU.
DOWNLOAD_QWEN25_14B=true
DOWNLOAD_QWEN25_CODER_14B=true
DOWNLOAD_DEEPSEEK_QWEN_14B=true

# EMBED — RAG embedder for the Linux/CUDA path (LlamaEmbedder). 768-d, which
# is the width of the chunks.embedding vector(768) column. Do NOT swap this
# for a model of a different dimension without migrating that column.
DOWNLOAD_BGE_BASE_EMBED=true
# -----------------------------------------------------------

mkdir -p "$SMALL_DIR" "$MEDIUM_DIR" "$LARGE_DIR" "$EMBED_DIR" "$WORKDIR"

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

echo "=== SMALL ==="
[ "$DOWNLOAD_QWEN25_CODER_05B" = true ] && download_model \
  "bartowski/Qwen2.5-Coder-0.5B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-0.5B-Instruct-Q8_0.gguf" \
  "Qwen2.5-Coder-0.5B-Instruct-Q8_0.gguf" "$SMALL_DIR"

[ "$DOWNLOAD_LLAMA32_1B" = true ] && download_model \
  "bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf" \
  "Llama-3.2-1B-Instruct-Q4_K_M.gguf" "$SMALL_DIR"

[ "$DOWNLOAD_LLAMA32_3B" = true ] && download_model \
  "bartowski/Llama-3.2-3B-Instruct-GGUF/resolve/main/Llama-3.2-3B-Instruct-Q4_K_M.gguf" \
  "Llama-3.2-3B-Instruct-Q4_K_M.gguf" "$SMALL_DIR"

[ "$DOWNLOAD_PHI4_MINI" = true ] && download_model \
  "bartowski/microsoft_Phi-4-mini-instruct-GGUF/resolve/main/microsoft_Phi-4-mini-instruct-Q4_K_M.gguf" \
  "Phi-4-mini-instruct-Q4_K_M.gguf" "$SMALL_DIR"

echo "=== MEDIUM ==="
[ "$DOWNLOAD_LLAMA31_8B" = true ] && download_model \
  "bartowski/Meta-Llama-3.1-8B-Instruct-GGUF/resolve/main/Meta-Llama-3.1-8B-Instruct-Q5_K_M.gguf" \
  "Meta-Llama-3.1-8B-Instruct-Q5_K_M.gguf" "$MEDIUM_DIR"

[ "$DOWNLOAD_QWEN25_7B" = true ] && download_model \
  "bartowski/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q5_K_M.gguf" \
  "Qwen2.5-7B-Instruct-Q5_K_M.gguf" "$MEDIUM_DIR"

[ "$DOWNLOAD_QWEN25_CODER_7B" = true ] && download_model \
  "bartowski/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-7B-Instruct-Q5_K_M.gguf" \
  "Qwen2.5-Coder-7B-Instruct-Q5_K_M.gguf" "$MEDIUM_DIR"

[ "$DOWNLOAD_QWEN25_MATH_7B" = true ] && download_model \
  "bartowski/Qwen2.5-Math-7B-Instruct-GGUF/resolve/main/Qwen2.5-Math-7B-Instruct-Q5_K_M.gguf" \
  "Qwen2.5-Math-7B-Instruct-Q5_K_M.gguf" "$MEDIUM_DIR"

[ "$DOWNLOAD_GRANITE_8B" = true ] && download_model \
  "bartowski/ibm-granite_granite-4.1-8b-GGUF/resolve/main/ibm-granite_granite-4.1-8b-Q4_K_M.gguf" \
  "granite-4.1-8b-Q4_K_M.gguf" "$MEDIUM_DIR"

[ "$DOWNLOAD_DEEPSEEK_LLAMA_8B" = true ] && download_model \
  "bartowski/DeepSeek-R1-Distill-Llama-8B-GGUF/resolve/main/DeepSeek-R1-Distill-Llama-8B-Q5_K_M.gguf" \
  "DeepSeek-R1-Distill-Llama-8B-Q5_K_M.gguf" "$MEDIUM_DIR"

echo "=== LARGE ==="
[ "$DOWNLOAD_QWEN25_14B" = true ] && download_model \
  "bartowski/Qwen2.5-14B-Instruct-GGUF/resolve/main/Qwen2.5-14B-Instruct-Q4_K_M.gguf" \
  "Qwen2.5-14B-Instruct-Q4_K_M.gguf" "$LARGE_DIR"

[ "$DOWNLOAD_QWEN25_CODER_14B" = true ] && download_model \
  "bartowski/Qwen2.5-Coder-14B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-14B-Instruct-Q4_K_M.gguf" \
  "Qwen2.5-Coder-14B-Instruct-Q4_K_M.gguf" "$LARGE_DIR"

[ "$DOWNLOAD_DEEPSEEK_QWEN_14B" = true ] && download_model \
  "bartowski/DeepSeek-R1-Distill-Qwen-14B-GGUF/resolve/main/DeepSeek-R1-Distill-Qwen-14B-Q4_K_M.gguf" \
  "DeepSeek-R1-Distill-Qwen-14B-Q4_K_M.gguf" "$LARGE_DIR"

echo "=== EMBED ==="
[ "$DOWNLOAD_BGE_BASE_EMBED" = true ] && download_model \
  "CompendiumLabs/bge-base-en-v1.5-gguf/resolve/main/bge-base-en-v1.5-f16.gguf" \
  "bge-base-en-v1.5-f16.gguf" "$EMBED_DIR"

rmdir "$WORKDIR" 2>/dev/null || true

echo
echo "=== Result ==="
for d in "$SMALL_DIR" "$MEDIUM_DIR" "$LARGE_DIR" "$EMBED_DIR"; do
  echo "${d#"$MODEL_DIR"/}:"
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
