#!/bin/bash
# Cofiswarm / Matrix — one-command installer for the compiled dist/ tree.
# Run it from inside the unpacked dist/ directory:  bash install.sh
#
#   1. verifies platform + Node                (hard requirements)
#   2. makes the native binaries executable
#   3. (optional) builds the Python sidecar venv  — orchestrate modes + RAG
#   4. (optional) builds the RAG pgvector image from docker/pgvector/Dockerfile
#
# Flags:
#   --no-python    skip the venv (run C++-only)
#   --no-docker    skip the RAG pgvector image
#   --python BIN   use a specific python interpreter (default: the first of
#                  python3, python3.14 … python3.11 that is >= 3.11)
set -euo pipefail

# dist/ root = the directory this script lives in.
DIST="$(cd "$(dirname "$0")" && pwd)"
WITH_PYTHON=1
WITH_DOCKER=1
PY=""   # empty: probe for a new enough interpreter (step 3)

while [ $# -gt 0 ]; do
  case "$1" in
    --no-python)   WITH_PYTHON=0 ;;
    --no-docker)   WITH_DOCKER=0 ;;
    --python)      shift; PY="${1:?--python needs an interpreter}" ;;
    -h|--help)     sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "[install] unknown flag: $1" >&2; exit 2 ;;
  esac
  shift
done

fail() { echo "[install] ERROR: $*" >&2; exit 1; }

# ── 1/4  Platform + Node preflight (hard requirements) ───────────────────────
echo "[install] checking prerequisites…"

OS="$(uname -s)"; ARCH="$(uname -m)"
case "$OS/$ARCH" in
  Darwin/arm64|Linux/x86_64|Linux/aarch64|Linux/arm64) : ;;
  *) fail "unsupported platform $OS/$ARCH — need macOS (arm64) or Linux (x64/arm64)." ;;
esac

command -v node >/dev/null 2>&1 || fail "Node not found on PATH — install Node ≥ 18."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
[ "$NODE_MAJOR" -ge 18 ] || fail "Node ≥ 18 required (found $(node -v))."
node "$DIST/macos-floor.mjs" || exit 1   # prints the upgrade message itself
echo "[install]   node $(node -v) ✓   platform $OS/$ARCH ✓"

# Soft check: llama-server is needed for GGUF agents but not for startup.
if ! command -v llama-server >/dev/null 2>&1; then
  echo "[install]   note: 'llama-server' not on PATH — LLAMA (GGUF) agents will be unavailable."
fi

# ── 2/4  Make native binaries executable ─────────────────────────────────────
for b in coordinator proxy; do
  [ -f "$DIST/bin/$b" ] || fail "missing native binary: bin/$b (incomplete dist?)."
done
chmod +x "$DIST"/bin/* 2>/dev/null || fail "could not chmod bin/* — check permissions."
echo "[install] native binaries are executable ✓"

# ── 3/4  Python sidecar venv (optional) ──────────────────────────────────────
# The pinned requirements resolve on Python >= 3.11 only (numpy 2.4.x). Stock
# macOS python3 is the Command Line Tools 3.9, so probe rather than trust it.
PY_MIN_MINOR=11
py_ver() { "$1" -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>/dev/null; }
new_enough() { [ "${1%%.*}" -gt 3 ] 2>/dev/null || { [ "${1%%.*}" = 3 ] && [ "${1#*.}" -ge "$PY_MIN_MINOR" ]; }; }

if [ "$WITH_PYTHON" -eq 1 ]; then
  found=""
  if [ -n "$PY" ]; then
    # Explicit --python: the user chose it, so a wrong one is an error, not a skip.
    v="$(py_ver "$PY")" || fail "--python $PY cannot be run."
    new_enough "$v" || fail "--python $PY is Python $v; the sidecars need >= 3.$PY_MIN_MINOR."
  else
    for c in python3 python3.14 python3.13 python3.12 python3.11; do
      v="$(py_ver "$c")" || continue
      if new_enough "$v"; then PY="$c"; break; fi
      found="$found $c=$v"
    done
  fi
  if [ -n "$PY" ]; then
    echo "[install] building Python venv with $PY $(py_ver "$PY") (orchestrate modes + RAG)…"
    # A venv left by an earlier run on too old a Python can never take the
    # requirements; rebuild it.
    if [ -x "$DIST/python/.venv/bin/python" ]; then
      vv="$(py_ver "$DIST/python/.venv/bin/python")" || vv="unrunnable"
      if ! new_enough "$vv"; then
        echo "[install]   existing venv is Python $vv (< 3.$PY_MIN_MINOR) — rebuilding it"
        rm -rf "$DIST/python/.venv" || fail "could not remove the old python/.venv"
      fi
    fi
    # pip/setuptools are seeded from the host Python's ensurepip and can be old
    # enough to carry known CVEs: upgrade both before the requirements.
    ( cd "$DIST/python" \
      && "$PY" -m venv .venv \
      && .venv/bin/pip install -q --upgrade pip setuptools \
      && .venv/bin/pip install -r requirements.txt ) \
      || fail "venv setup failed — re-run with --no-python to skip, or fix the error above."
    # gguf: llama.cpp's reference dequantizer, for gguf-to-mlx.py (mlx's own GGUF
    # reader decodes Q4_K wrongly). MLX runs only on Apple Silicon, so only there.
    if [ "$OS/$ARCH" = Darwin/arm64 ]; then
      "$DIST/python/.venv/bin/pip" install -q gguf==0.19.0 \
        || fail "pip install gguf failed — needed by gguf-to-mlx.py; see the error above."
    fi
    # Precompile the sidecar sources to bytecode with the venv's own interpreter
    # (.pyc is version-specific). stage-dist.sh ships no __pycache__, and an install
    # dir the user cannot write to would otherwise recompile on every start.
    # pip already compiled the venv's site-packages, so skip .venv.
    ( cd "$DIST/python" && .venv/bin/python -m compileall -q -j 0 -x '(^|/)\.venv/' . ) \
      || fail "bytecode compile failed — a sidecar source file has an error (see above)."
    echo "[install] Python sidecars ready ✓ (bytecode precompiled)"
  else
    echo "[install]   no Python >= 3.$PY_MIN_MINOR on PATH${found:+ (found:$found)} — skipping venv (orchestrate modes + RAG disabled)."
    echo "[install]   enable later: install one (macOS: brew install python@3.12), then re-run: bash install.sh"
  fi
else
  echo "[install] --no-python: skipping venv (C++-only mode)."
fi

# ── 4/4  RAG pgvector image (optional) ───────────────────────────────────────
# Staged from ccc_docker/pgvector. Built here, not pulled: the upstream image
# carries unfixed CVEs. Docker is optional; without it the rest of the app runs.
RAG_DIR="$DIST/docker/pgvector"
if [ "$WITH_DOCKER" -eq 1 ]; then
  [ -f "$RAG_DIR/Dockerfile" ] || fail "missing docker/pgvector/Dockerfile (incomplete dist?)."
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "[install]   note: Docker is not available — the RAG pgvector image was not built."
    echo "[install]   enable later: start Docker, then re-run: bash install.sh"
  else
    COMPOSE="$RAG_DIR/docker-compose.yml"
    [ -f "$COMPOSE" ] || fail "missing docker/pgvector/docker-compose.yml (incomplete dist?)."
    IMAGE="$(awk '/^[[:space:]]*image:/ { print $2; exit }' "$COMPOSE")"
    [ -n "$IMAGE" ] || fail "docker/pgvector/docker-compose.yml has no image name."
    echo "[install] building the RAG pgvector image ($IMAGE)…"
    docker build -t "$IMAGE" -f "$RAG_DIR/Dockerfile" "$RAG_DIR" \
      || fail "RAG image build failed — re-run with --no-docker to skip, or fix the error above."
    echo "[install] RAG pgvector image ready ✓"
    echo "[install]   start the store: docker compose -f docker/pgvector/docker-compose.yml -p matrix-rag up -d"
  fi
else
  echo "[install] --no-docker: skipping the RAG pgvector image."
fi

# ── Done ─────────────────────────────────────────────────────────────────────
cat <<EOF

[install] done. Next steps:
  1. Launch:   node cofiswarm-desktop.mjs
  2. Open:     http://localhost:3000
EOF
