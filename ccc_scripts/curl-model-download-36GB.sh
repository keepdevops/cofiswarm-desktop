#!/bin/bash
# ================================================
# Cofiswarm 13-Agent Model Downloader for M3 36GB
# Target: $MATRIX_MODEL_DIR, else the per-OS default (model-dir.sh).
# Organized by size
# ================================================
#
# Sized for a 36 GB M3; on a smaller Linux box prefer ccc_scripts/models_hf.sh,
# which fetches only the roster the swarm-config tier actually names.
#
# The destination used to be hardcoded to the macOS /Users/Shared/llama/models.
# On Linux that silently created a bogus /Users tree and parked ~36 GB where
# nothing looks for it — the coordinator resolves models under MATRIX_MODEL_DIR
# (/opt/cofiswarm-desktop/models by default), so honour that here as models_hf.sh does.
set -e  # Exit on error

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=model-dir.sh
. "$SCRIPT_DIR/model-dir.sh"
TARGET_DIR="$(default_model_dir)"
mkdir -p "$TARGET_DIR"/{small,medium,large}
cd "$TARGET_DIR"

echo "🚀 Starting download of models for 13-agent Cofiswarm setup..."
echo "Target directory: $TARGET_DIR"

# ================================================
# LARGE (~8-10+ GB) - For critical agents (Architect, Programmer, etc.)
# ================================================
echo "📥 Downloading LARGE models..."

# Qwen2.5-14B (Architect / heavy tasks)
curl -L -o "$TARGET_DIR/large/Qwen2.5-14B-Instruct-Q4_K_M.gguf" \
  https://huggingface.co/bartowski/Qwen2.5-14B-Instruct-GGUF/resolve/main/Qwen2.5-14B-Instruct-Q4_K_M.gguf

# DeepSeek-Coder-V2-Lite (Programmer / Debugger)
curl -L -o "$TARGET_DIR/large/DeepSeek-Coder-V2-Lite-Instruct-Q4_K_M.gguf" \
  https://huggingface.co/bartowski/DeepSeek-Coder-V2-Lite-Instruct-GGUF/resolve/main/DeepSeek-Coder-V2-Lite-Instruct-Q4_K_M.gguf

# Gemma-2-9B (Reviewer, UI/UX, Documenter)
curl -L -o "$TARGET_DIR/large/gemma-2-9b-it-Q4_K_M.gguf" \
  https://huggingface.co/bartowski/gemma-2-9b-it-GGUF/resolve/main/gemma-2-9b-it-Q4_K_M.gguf

# ================================================
# MEDIUM (~4-6 GB) - Core agents (Llama 3.1 8B)
# ================================================
echo "📥 Downloading MEDIUM models..."

# Llama-3.1-8B (Reviewer, Synthesizer, Researcher, etc.)
curl -L -o "$TARGET_DIR/medium/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf" \
  https://huggingface.co/bartowski/Meta-Llama-3.1-8B-Instruct-GGUF/resolve/main/Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf

# Qwen2.5-Coder-7B (Programmer / Optimizer)
curl -L -o "$TARGET_DIR/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf" \
  https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/main/qwen2.5-coder-7b-instruct-q4_k_m.gguf

# ================================================
# SMALL (~2-3 GB) - Light agents (Classifier, Security, Deployer, etc.)
# ================================================
echo "📥 Downloading SMALL models..."

# Phi-4 / Phi-3 Mini (Security, Deployer, Classifier)
curl -L -o "$TARGET_DIR/small/Phi-3-mini-4k-instruct-q4.gguf" \
  https://huggingface.co/microsoft/Phi-3-mini-4k-instruct-gguf/resolve/main/Phi-3-mini-4k-instruct-q4.gguf

# Gemma-2-2B (Fast Classifier / Router)
curl -L -o "$TARGET_DIR/small/gemma-2-2b-it-Q4_K_M.gguf" \
  https://huggingface.co/bartowski/gemma-2-2b-it-GGUF/resolve/main/gemma-2-2b-it-Q4_K_M.gguf

echo "✅ All downloads completed!"
echo ""
echo "📁 Organization summary:"
echo "   → Large  models: $TARGET_DIR/large/"
echo "   → Medium models: $TARGET_DIR/medium/"
echo "   → Small  models: $TARGET_DIR/small/"
echo ""
echo "Next steps:"
echo "1. Point your Cofiswarm config to these paths."
echo "2. Assign stronger models (large/medium) to Programmer, Architect, Reviewer."
echo "3. Use small models for Classifier and light agents."
echo "4. Monitor memory in Activity Monitor while running all 13 agents."
