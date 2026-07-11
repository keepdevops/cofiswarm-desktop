set -e
echo "=================================================="
echo "  MLX + llama.cpp Setup for Apple M3"
echo "=================================================="
echo "→ Setting up Conda environment..."
conda env update -n mlx-env -f environment.yml --prune
conda activate mlx-env
echo "✅ Python: $(python --version)"
echo "✅ MLX available: $(python -c 'import mlx; print(mlx.__version__)' 2>/dev/null || echo 'Not installed')"
echo "→ Installing/updating MLX packages..."
pip install -U mlx mlx-lm huggingface-hub
echo "→ Setting up llama.cpp with Metal (M3 optimized)..."
LLAMA_DIR="$HOME/cofiswarmdev/llama.cpp"
if [ ! -d "$LLAMA_DIR" ]; then
    echo "Cloning llama.cpp..."
    git clone https://github.com/ggerganov/llama.cpp.git "$LLAMA_DIR"
    cd "$LLAMA_DIR"
else
    echo "Updating llama.cpp..."
    cd "$LLAMA_DIR"
    git pull
fi
echo "Building llama.cpp with Metal backend..."
make clean
LLAMA_METAL=1 make -j$(sysctl -n hw.logicalcpu)
sudo ln -sf "$LLAMA_DIR/llama-server" /usr/local/bin/llama-server 2>/dev/null || true
echo "✅ llama-server built with Metal support"
echo "→ Downloading optimized models for MLX/M3..."
MODELS_DIR="$HOME/Shared/llama/models"
mkdir -p "$MODELS_DIR"
download_mlx_model() {
    local repo=$1
    local name=$(basename "$repo")
    echo "Downloading $name for MLX..."
    python -c "
from mlx_lm import load
import mlx.core as mx
print('Converting $name to MLX format...')
load('$repo', '$MODELS_DIR/$name-mlx')
print('Done!')
" 2>/dev/null || echo "→ Skipped or already exists: $name"
}
download_mlx_model "mlx-community/Llama-3.1-8B-Instruct-4bit" || true
echo "✅ Models ready in $MODELS_DIR"
echo ""
echo "=================================================="
echo "MLX + llama.cpp Setup Complete for M3!"
echo "=================================================="
echo ""
echo "Next steps:"
echo "1. Run: ./cofiswarm-2-launch.sh"
echo "2. In the UI, select MLX or llama.cpp backend"
echo "3. Models location: $MODELS_DIR"
echo ""
echo "Useful commands:"
echo "   llama-server --model $MODELS_DIR/... -c 8192 --port 8080"
echo "   python -m mlx_lm.generate --model $MODELS_DIR/... --prompt 'Hello'"
EOF
