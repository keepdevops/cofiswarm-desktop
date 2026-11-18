#!/usr/bin/env bash
# curl-model-download-36GB.sh — fetch the model set sized for a 36 GB M3.
#
# The models are the catalogue entries tagged "m3-36gb" in
# DATA/config/model-catalog.json (~35 GB): Qwen2.5-14B, DeepSeek-Coder-V2-Lite,
# Gemma-2-9B, Llama-3.1-8B Q4, Qwen2.5-Coder-7B Q4, Phi-3-mini, Gemma-2-2B.
# This used to be its own hardcoded list of bare curl calls; it is now
# models_hf.sh --tag m3-36gb, so it shares the catalogue, the target directory
# (MATRIX_MODEL_DIR, else /opt/cofiswarm-desktop/models), skip-if-present, and
# a non-zero exit when any download fails. `bash curl-model-download-36GB.sh
# --list` shows the catalogue; other flags pass through (e.g. --skip ID).
#
# On a smaller box prefer models_hf.sh's defaults, the roster the profiles name.
#
# Downloads come straight from huggingface.co, as this script always did;
# MODELS_HF_BASE overrides it (models_hf.sh alone defaults to hf-mirror.com).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export MODELS_HF_BASE="${MODELS_HF_BASE:-https://huggingface.co}"
exec bash "$SCRIPT_DIR/models_hf.sh" --tag m3-36gb "$@"
