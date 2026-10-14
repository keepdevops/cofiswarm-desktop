#!/usr/bin/env bash
# ================================================
# Cofiswarm model cleanup — GGUF + MLX weights under ONE model directory.
#
#   cleanup-models.sh [DIR]            list what would be removed (dry run)
#   cleanup-models.sh [DIR] --apply    remove it, after typing YES
#   cleanup-models.sh [DIR] --apply --yes   remove it without the prompt
#
# DIR defaults to $MATRIX_MODEL_DIR, else the per-OS default the proxy uses
# (cpp_core/src/config/path_expand.cpp): /Users/Shared/llama/models on macOS,
# /opt/matrix/models on Linux.
#
# The old script scanned all of /Users/Shared, $HOME/Models and
# $HOME/.cache/huggingface, then ran `rm -rf` on every directory whose name
# matched *mlx* — source checkouts, conda envs and other tools' models
# included — and broke on paths with spaces. Now:
#   * one root, and roots that are too broad (/, $HOME, /Users/Shared, …) are refused
#   * only *.gguf / *.safetensors files are deleted, plus an MLX model folder as
#     a whole only when every file in it is a model artifact
#   * anything a running process has open (a live llama-server/mlx_lm) is skipped
#   * dry run unless --apply; every failed removal is reported and fails the run
# ================================================
set -uo pipefail

usage() { sed -n '4,8p' "$0" | sed 's/^# \{0,1\}//'; }

APPLY=0; ASSUME_YES=0; ROOT=""
for arg in "$@"; do
    case "$arg" in
        --apply) APPLY=1 ;;
        --yes)   ASSUME_YES=1 ;;
        -h|--help) usage; exit 0 ;;
        -*) echo "ERROR: unknown option: $arg" >&2; usage >&2; exit 2 ;;
        *)  [ -n "$ROOT" ] && { echo "ERROR: only one DIR allowed" >&2; exit 2; }
            ROOT="$arg" ;;
    esac
done

if [ -z "$ROOT" ]; then
    if [ -n "${MATRIX_MODEL_DIR:-}" ]; then ROOT="$MATRIX_MODEL_DIR"
    elif [ "$(uname -s)" = "Darwin" ]; then ROOT="/Users/Shared/llama/models"
    else ROOT="/opt/matrix/models"; fi
fi

if [ ! -d "$ROOT" ]; then
    echo "ERROR: model directory not found: $ROOT" >&2
    exit 1
fi
ROOT="$(cd "$ROOT" && pwd -P)"   # resolve symlinks so the guard below sees the real path

# A model directory is a leaf store, never a home or a shared top-level dir.
case "$ROOT" in
    /|/Users|/Users/Shared|/home|/opt|/opt/matrix|/tmp|/private/tmp|/var|/usr|/usr/local|"$HOME"|"$(cd "$HOME" && pwd -P)")
        echo "ERROR: refusing to clean $ROOT — too broad. Point at the model directory itself." >&2
        exit 1 ;;
esac

# In use = some process has it open. llama-server mmaps its GGUF and mlx_lm
# opens its safetensors, so lsof sees both. Without lsof we cannot tell, so we
# say so and treat everything as in use (nothing is deleted).
HAVE_LSOF=1
command -v lsof >/dev/null 2>&1 || {
    HAVE_LSOF=0
    echo "WARNING: lsof not found — cannot tell which models are loaded; nothing will be deleted." >&2
}
in_use() {
    [ "$HAVE_LSOF" -eq 0 ] && return 0
    [ -n "$(lsof -t -- "$1" 2>/dev/null)" ]
}

# An MLX model folder holds config.json + *.safetensors and nothing but model
# artifacts. Anything else in it (code, a .git, notes) and we only take weights.
is_model_only_dir() {
    local d="$1" f base
    [ -f "$d/config.json" ] || return 1
    compgen -G "$d/*.safetensors" >/dev/null || return 1
    while IFS= read -r -d '' f; do
        base="$(basename "$f")"
        case "$base" in
            *.safetensors|*.json|*.txt|*.model|*.tiktoken|*.jinja|*.md|*.py|.gitattributes) ;;
            *) return 1 ;;
        esac
        # .py is only allowed for the custom-code files HF ships next to weights
        case "$base" in *.py) [[ "$base" == modeling_* || "$base" == configuration_* || "$base" == tokenization_* ]] || return 1 ;; esac
    done < <(find "$d" -mindepth 1 \( -type f -o -type l \) -print0)
    # No subdirectories: a nested tree is not a single model.
    [ -z "$(find "$d" -mindepth 1 -type d -print -quit)" ]
}

echo "🔍 Model cleanup — root: $ROOT"
[ "$APPLY" -eq 1 ] || echo "   (dry run — pass --apply to delete)"
echo "================================================"

DIRS=(); FILES=(); SKIPPED=()

# Whole MLX model folders first.
while IFS= read -r -d '' cfg; do
    d="$(dirname "$cfg")"
    is_model_only_dir "$d" || continue
    busy=0
    while IFS= read -r -d '' w; do in_use "$w" && { busy=1; break; }; done \
        < <(find "$d" -maxdepth 1 -name '*.safetensors' -print0)
    if [ "$busy" -eq 1 ]; then SKIPPED+=("$d"); else DIRS+=("$d"); fi
done < <(find "$ROOT" -type f -name config.json -print0)

# Then loose weight files (and symlinks to them) not inside a folder above.
inside_dir() {
    local p="$1" d
    for d in "${DIRS[@]+"${DIRS[@]}"}" "${SKIPPED[@]+"${SKIPPED[@]}"}"; do
        [[ "$p" == "$d"/* ]] && return 0
    done
    return 1
}
while IFS= read -r -d '' f; do
    inside_dir "$f" && continue
    if [ -L "$f" ]; then FILES+=("$f"); continue; fi   # a link holds no data; never "in use" itself
    if in_use "$f"; then SKIPPED+=("$f"); else FILES+=("$f"); fi
done < <(find "$ROOT" \( -type f -o -type l \) \( -name '*.gguf' -o -name '*.safetensors' \) -print0)

if [ ${#DIRS[@]} -eq 0 ] && [ ${#FILES[@]} -eq 0 ]; then
    echo "No removable model files under $ROOT."
    [ ${#SKIPPED[@]} -gt 0 ] && printf '   in use, kept: %s\n' "${SKIPPED[@]}"
    exit 0
fi

for d in "${DIRS[@]+"${DIRS[@]}"}"; do
    printf '   [mlx dir] %s  →  %s\n' "$d" "$(du -sh "$d" 2>/dev/null | cut -f1)"
done
for f in "${FILES[@]+"${FILES[@]}"}"; do
    if [ -L "$f" ]; then printf '   [link]    %s\n' "$f"
    else printf '   [weights] %s  →  %s\n' "$f" "$(du -sh "$f" 2>/dev/null | cut -f1)"; fi
done
for s in "${SKIPPED[@]+"${SKIPPED[@]}"}"; do
    printf '   [in use — kept] %s\n' "$s"
done

[ "$APPLY" -eq 1 ] || { echo ""; echo "Dry run: nothing deleted. Re-run with --apply to remove the items above."; exit 0; }

if [ "$ASSUME_YES" -eq 0 ]; then
    echo ""
    read -r -p "⚠️  Delete the ${#DIRS[@]} folder(s) and ${#FILES[@]} file(s) above? Type 'YES': " CONFIRM
    [ "$CONFIRM" = "YES" ] || { echo "❌ Cleanup cancelled."; exit 0; }
fi

FAILED=0; REMOVED=0
for d in "${DIRS[@]+"${DIRS[@]}"}"; do
    if rm -rf -- "$d"; then REMOVED=$((REMOVED + 1))
    else echo "ERROR: could not remove $d" >&2; FAILED=$((FAILED + 1)); fi
done
for f in "${FILES[@]+"${FILES[@]}"}"; do
    if rm -f -- "$f"; then REMOVED=$((REMOVED + 1))
    else echo "ERROR: could not remove $f" >&2; FAILED=$((FAILED + 1)); fi
done
# Weight files whose target was just removed leave dangling links; report them.
while IFS= read -r -d '' l; do
    echo "   note: dangling link left behind: $l"
done < <(find "$ROOT" -type l ! -exec test -e {} \; -print0)

echo ""
echo "✅ Removed $REMOVED item(s) from $ROOT"
du -sh "$ROOT" 2>/dev/null | sed 's/^/💾 Remaining: /'
if [ "$FAILED" -gt 0 ]; then
    echo "❌ $FAILED item(s) could not be removed — see errors above." >&2
    exit 1
fi
