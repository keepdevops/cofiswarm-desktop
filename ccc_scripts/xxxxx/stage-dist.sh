#!/bin/bash
# Stages the publishable dist/ tree: for build-dist.sh, and for `npm pack` when no
# finished build exists (xxxxx/prepack.sh).
# Binaries are NOT staged here — build-dist.sh (or `npm run build:bin`) installs
# them into dist/bin/. This script stages everything else: web, configs, python,
# launcher, installer, docs.
set -euo pipefail

# Resolve the repo root by walking up to the package.json, wherever under
# ccc_scripts/ this script sits.
ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
DIST="$ROOT/dist"

if [[ ! -d "$ROOT/build" ]]; then
  echo "[stage-dist] $ROOT/build missing — run 'npm run build' first" >&2
  exit 1
fi

rm -rf "$DIST/web" "$DIST/config"
mkdir -p "$DIST/web" "$DIST/config"

cp -R "$ROOT/build"/* "$DIST/web/"

# Agents are the live ./swarm-config.json roster when that file exists
# (descriptions, prompts, and the rest of each agent). coordinator/ui/rag stay
# the tracked stock, so saved modes and presets do not ship.
python3 "$ROOT/ccc_scripts/build_swarm_config.py" --stock --output "$DIST/config/default.json"
# Mac starter setups (--profile mac-16gb / mac-mlx): the same agents, placed for the machine.
if [[ "$(uname -s)" == Darwin ]]; then
  python3 "$ROOT/ccc_scripts/build_starters.py" "$DIST/config"
fi
# Writer locks, not part of the package.
rm -f "$DIST/config/"*.lock

# Remove source maps — they expose original source code in the published package.
find "$DIST/web" -name '*.map' -delete

cp "$ROOT/DATA/config/stack-defaults.json"           "$DIST/config/stack-defaults.json"

# ── Python sidecars: orchestrate (:3003) + rag-ingest (:8001) ─────────────────
# dist/python holds orchestration/, cari_store/ and scripts/rag-ingest-server.py
# side by side; rag-ingest-server.py finds the package there as well as in the
# repo (COMPUTE/orchestration). Production only — tests and __pycache__ are
# pruned so dist/python mirrors the test-free dist/bin.
rm -rf "$DIST/python"
mkdir -p "$DIST/python/scripts"
cp -R "$ROOT/COMPUTE/orchestration"               "$DIST/python/orchestration"
cp -R "$ROOT/COMPUTE/backends"                    "$DIST/python/backends"
# Data-layer repositories, imported by orchestration as top-level cari_store.
cp -R "$ROOT/DATA/cari_store"                 "$DIST/python/cari_store"
# pgvector migrations: MigrationsRepo.shipped() reads them beside cari_store.
cp -R "$ROOT/DATA/migrations"                 "$DIST/python/migrations"
# config/agents/*.json + coordinator.json — SwarmFactory loads these relative to
# the package root (dist/python/config) at sidecar startup.
cp -R "$ROOT/DATA/config"                      "$DIST/python/config"
cp "$ROOT/ccc_scripts/rag-ingest-server.py"   "$DIST/python/scripts/"
cp "$ROOT/COMPUTE/orchestration/requirements.txt" "$DIST/python/requirements.txt"
find "$DIST/python" -type d -name '__pycache__' -prune -exec rm -rf {} +
find "$DIST/python" -type d -name 'tests'        -prune -exec rm -rf {} +
find "$DIST/python" -type f \( -name 'test_*.py' -o -name '*_test.py' -o -name 'conftest.py' \) -delete
# Per-machine roster markers (gitignored) and editor/OS litter never ship.
find "$DIST/python" -type f \( -name '.default*' -o -name '.DS_Store' -o -name '*.pyc' \) -delete

# ── Node launcher + its deps ─────────────────────────────────────────────────
# cofiswarm-desktop.mjs resolves pkgRoot = <its dir>/..  then loads <pkgRoot>/dist/*, so it
# must sit at the ROOT of dist/ (NOT dist/bin/) for the standalone tree to run.
cp "$ROOT/ccc_scripts/bin/cofiswarm-desktop.mjs"           "$DIST/cofiswarm-desktop.mjs"
cp "$ROOT/ccc_scripts/bin/stack-ports.mjs"                 "$DIST/stack-ports.mjs"
cp "$ROOT/ccc_scripts/bin/cli-args.mjs"                    "$DIST/cli-args.mjs"
cp "$ROOT/ccc_scripts/bin/models.mjs"                      "$DIST/models.mjs"
cp "$ROOT/ccc_scripts/bin/models-cmd.mjs"                  "$DIST/models-cmd.mjs"
cp "$ROOT/ccc_scripts/bin/models-fit.mjs"                  "$DIST/models-fit.mjs"
cp "$ROOT/ccc_scripts/bin/embed-server.mjs"                "$DIST/embed-server.mjs"
cp "$ROOT/ccc_scripts/bin/coordinator-watch.mjs"           "$DIST/coordinator-watch.mjs"
cp "$ROOT/ccc_scripts/bin/macos-floor.mjs"                 "$DIST/macos-floor.mjs"
cp "$ROOT/ccc_scripts/bin/engine-env.mjs"                  "$DIST/engine-env.mjs"
cp "$ROOT/ccc_scripts/bin/models-mlx.mjs"                  "$DIST/models-mlx.mjs"
# `cofiswarm-desktop models` runs the catalogue downloader; a tarball has no ccc_scripts/.
mkdir -p "$DIST/scripts"
# gguf-to-mlx.py + gguf_mlx_map.py: the GGUF -> MLX converter (run with python/.venv).
for f in models_hf.sh model_catalog.py model-dir.sh stack-defaults.sh gguf-to-mlx.py gguf_mlx_map.py \
         mlx-models.sh mlx-env.sh; do
  cp "$ROOT/ccc_scripts/$f" "$DIST/scripts/$f"
done
cp "$ROOT/ccc_scripts/bin/cofiswarm-desktop-uninstall.mjs" "$DIST/cofiswarm-desktop-uninstall.mjs"

# RAG store image. install.sh builds it. The compose initdb mount is rewritten
# from the repo's DATA/migrations/rag to the staged python/migrations/rag.
mkdir -p "$DIST/docker/pgvector"
cp "$ROOT/ccc_docker/pgvector/Dockerfile" "$DIST/docker/pgvector/Dockerfile"
sed 's|../../DATA/migrations/rag|../../python/migrations/rag|' \
  "$ROOT/ccc_docker/pgvector/docker-compose.yml" > "$DIST/docker/pgvector/docker-compose.yml"

# One-command installer for the standalone dist/ (chmod + venv + RAG image).
cp "$ROOT/ccc_scripts/dist-install.sh"  "$DIST/install.sh"
chmod +x "$DIST/install.sh"

# Install instructions for whoever runs the compiled dist/.
cp "$ROOT/ccc_scripts/dist-INSTALL.md" "$DIST/INSTALL.md"
# The license and notices ship with the product.
cp "$ROOT/LICENSE.md" "$ROOT/NOTICE" "$DIST/"

echo "[stage-dist] staged web + configs + python + RAG image + launcher + install.sh + INSTALL.md + LICENSE into $DIST"
