#!/bin/bash
# ================================================
# Advanced Cofiswarm Model Cleanup Script
# Finds and removes GGUF + MLX models recursively
# ================================================

set -e

# Default search roots (you can edit these). Non-existent roots are skipped by
# the scan loop below, so both platforms' lists can be present at once — but the
# configured model dir has to be in here or the scan misses every model the
# stack actually uses. On Linux that is $MATRIX_MODEL_DIR (default
# /opt/matrix/models); the /Users/Shared entries are the macOS layout and simply
# do not exist there.
if [ "$(uname -s)" = "Darwin" ]; then
    _default_model_dir="/Users/Shared/llama/models"
else
    _default_model_dir="/opt/matrix/models"
fi
SEARCH_ROOTS=(
    "${MATRIX_MODEL_DIR:-$_default_model_dir}"
    "/Users/Shared/Models"
    "/Users/Shared/llama/models"
    "$HOME/Models"
    "$HOME/.cache/llama.cpp"
    "$HOME/.cache/huggingface"
    "/Users/Shared"
)

echo "🔍 Model Cleanup Scanner for GGUF + MLX"
echo "================================================"

# Collect all directories containing model files
declare -a MODEL_DIRS

echo "Scanning for GGUF and MLX models..."

for root in "${SEARCH_ROOTS[@]}"; do
    if [ -d "$root" ]; then
        echo "   Scanning: $root"
        
        # Find GGUF files
        while IFS= read -r file; do
            dir=$(dirname "$file")
            if [[ ! " ${MODEL_DIRS[*]} " =~ " ${dir} " ]]; then
                MODEL_DIRS+=("$dir")
            fi
        done < <(find "$root" -type f \( -name "*.gguf" -o -name "*.bin" \) 2>/dev/null)
        
        # Find MLX model directories (common patterns)
        while IFS= read -r dir; do
            if [[ ! " ${MODEL_DIRS[*]} " =~ " ${dir} " ]]; then
                MODEL_DIRS+=("$dir")
            fi
        done < <(find "$root" -type d \( -name "mlx_model" -o -name "*mlx*" -o -path "*/models/*" \) 2>/dev/null | head -n 50)
        
        # Find common MLX / HF model files
        while IFS= read -r file; do
            dir=$(dirname "$file")
            if [[ ! " ${MODEL_DIRS[*]} " =~ " ${dir} " ]]; then
                MODEL_DIRS+=("$dir")
            fi
        done < <(find "$root" -type f \( -name "*.safetensors" -o -name "config.json" \) -path "*/models/*" 2>/dev/null | head -n 30)
    fi
done

# Remove duplicates and sort
MODEL_DIRS=($(printf '%s\n' "${MODEL_DIRS[@]}" | sort -u))

echo ""
echo "📍 Found $(echo ${#MODEL_DIRS[@]} ) directories containing models:"

if [ ${#MODEL_DIRS[@]} -eq 0 ]; then
    echo "   No model directories found."
    exit 0
fi

for i in "${!MODEL_DIRS[@]}"; do
    size=$(du -sh "${MODEL_DIRS[$i]}" 2>/dev/null | cut -f1)
    echo "   $((i+1)). ${MODEL_DIRS[$i]}  →  $size"
done

echo ""
echo "⚠️  This will delete GGUF files and common MLX model files from the above directories."
read -p "Type 'YES' to proceed with cleanup: " CONFIRM

if [[ "$CONFIRM" != "YES" ]]; then
    echo "❌ Cleanup cancelled."
    exit 0
fi

echo "🗑️  Cleaning up..."

TOTAL_DELETED=0

for dir in "${MODEL_DIRS[@]}"; do
    echo "   Cleaning: $dir"
    
    # Delete GGUF files
    deleted_gguf=$(find "$dir" -type f -name "*.gguf" -delete -print | wc -l | tr -d ' ')
    TOTAL_DELETED=$((TOTAL_DELETED + deleted_gguf))
    
    # Delete other common model weights
    deleted_safetensors=$(find "$dir" -type f -name "*.safetensors" -delete -print | wc -l | tr -d ' ')
    TOTAL_DELETED=$((TOTAL_DELETED + deleted_safetensors))
    
    # Delete MLX-specific folders if they are model-only
    find "$dir" -type d -name "mlx_model" -exec rm -rf {} + 2>/dev/null || true
    find "$dir" -type d -name "*mlx*" -exec rm -rf {} + 2>/dev/null || true
done

echo ""
echo "✅ Cleanup finished!"
echo "   • Directories processed : ${#MODEL_DIRS[@]}"
echo "   • Files removed         : $TOTAL_DELETED"
echo ""

# Show remaining space
echo "💾 Space freed in search roots:"
for root in "${SEARCH_ROOTS[@]}"; do
    if [ -d "$root" ]; then
        du -sh "$root" 2>/dev/null || true
    fi
done

echo ""
echo "Ready for fresh model downloads into ${SEARCH_ROOTS[0]}/"
