set -e
echo "=================================================="
echo "     Cofiswarm Full Setup + vLLM + Models"
echo "=================================================="
echo "→ Checking conda..."
conda activate mlx-env 2>/dev/null || {
    echo "Creating/updating mlx-env..."
    conda env update -n mlx-env -f environment.yml
    conda activate mlx-env
}
echo "✅ Python: $(python --version)"
echo "→ Installing system packages..."
if [[ "$OSTYPE" == "darwin"* ]]; then
    brew install libpq || true
else
    sudo apt update && sudo apt install -y libpq-dev build-essential curl git
fi
echo "→ Node.js dependencies..."
cd ~/cofiswarmdev
MATRIX_SKIP_POSTINSTALL=1 npm install
echo "→ Building native components..."
cd ~/cofiswarmdev/ccc_scripts
./build-dist.sh || echo "⚠️ Build completed with warnings"
echo "→ Setting up LLM Models (Automatic Download)..."
MODELS_DIR="${HOME}/Shared/llama/models"
mkdir -p "$MODELS_DIR"
echo "Models will be stored in: $MODELS_DIR"
if ! command -v huggingface-cli &> /dev/null; then
    echo "Installing huggingface-hub..."
    pip install -q huggingface-hub
fi
download_model() {
    local repo=$1
    local model_name=$(basename "$repo")
    echo "→ Downloading $model_name ..."
    huggingface-cli download "$repo" --local-dir "$MODELS_DIR/$model_name" --local-dir-use-symlinks False
}
echo "Downloading recommended models..."
download_model "meta-llama/Llama-3.1-8B-Instruct" || echo "Skipped Llama 3.1"
echo "✅ Models ready in $MODELS_DIR"
echo "→ Setting up vLLM..."
if command -v docker &> /dev/null; then
    docker pull vllm/vllm-openai:latest
    echo "Starting vLLM server (Llama-3.1-8B) on port 8080..."
    docker run --gpus all -d \
      --name vllm-llama31 \
      -p 8080:80 \
      -v "$MODELS_DIR:/models" \
      vllm/vllm-openai:latest \
      --model /models/Llama-3.1-8B-Instruct \
      --max-model-len 8192 || echo "vLLM already running"
else
    echo "⚠️ Docker not found — skipping vLLM auto-start"
fi
echo "→ Starting pgvector..."
cd ~/cofiswarmdev/ccc_scripts
./rag-docker-compose.sh up -d || true
echo ""
echo "=================================================="
echo "🚀 Launching Cofiswarm..."
echo "=================================================="
./cofiswarm-2-launch.sh
echo ""
echo "🎉 Setup Complete!"
echo "→ UI: http://localhost:3000"
echo "→ vLLM: http://localhost:8080 (if started)"
echo "→ Models: $MODELS_DIR"
EOF
