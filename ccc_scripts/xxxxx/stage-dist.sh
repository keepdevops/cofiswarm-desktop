#!/bin/bash
# Stages the publishable dist/ tree before `npm pack` / `npm publish`.
# Binaries are NOT staged here — build-dist.sh (or `npm run build:bin`) installs
# them into dist/bin/. This script stages everything else: web, configs, python,
# launcher, installer, docs.
set -euo pipefail

# Resolve the repo root by walking up to the package.json — robust to where this
# script is located (works from scripts/ or scripts/<subdir>/).
ROOT="$(cd "$(dirname "$0")" && while [ ! -f package.json ] && [ "$PWD" != / ]; do cd ..; done && pwd)"
DIST="$ROOT/dist"

if [[ ! -d "$ROOT/build" ]]; then
  echo "[stage-dist] $ROOT/build missing — run 'npm run build' first" >&2
  exit 1
fi

rm -rf "$DIST/web" "$DIST/config"
mkdir -p "$DIST/web" "$DIST/config"

cp -R "$ROOT/build"/* "$DIST/web/"

# Regenerate swarm-config.json from per-agent files in config/agents/
python3 "$ROOT/ccc_scripts/build_swarm_config.py"

# Remove source maps — they expose original source code in the published package.
find "$DIST/web" -name '*.map' -delete

cp "$ROOT/swarm-config.json"                    "$DIST/config/default.json"
cp "$ROOT/swarm-config-12gb.json"               "$DIST/config/12gb.json"
cp "$ROOT/swarm-config-16gb.json"               "$DIST/config/16gb.json"
cp "$ROOT/swarm-config-32gb.json"               "$DIST/config/32gb.json"
cp "$ROOT/swarm-config-8agents-text-image.json" "$DIST/config/8agents.json"
# coordinator.json — the launcher stages this into the run dir so the proxy's
# configure + port-write paths (config/coordinator.json) resolve.
cp "$ROOT/ccc_config/coordinator.json"              "$DIST/config/coordinator.json"
cp "$ROOT/ccc_config/stack-defaults.json"           "$DIST/config/stack-defaults.json"

# ── Python sidecars: orchestrate (:3003) + rag-ingest (:8001) ─────────────────
# Mirror the repo's relative layout (orchestration/ + scripts/rag-ingest-server.py)
# so rag-ingest-server.py's ROOT = __file__.parent.parent still resolves the
# orchestration package with no source edits. Production only — tests and
# __pycache__ are pruned so dist/python mirrors the test-free dist/bin.
rm -rf "$DIST/python"
mkdir -p "$DIST/python/scripts"
cp -R "$ROOT/ccc_inf/orchestration"               "$DIST/python/orchestration"
cp -R "$ROOT/ccc_inf/backends"                    "$DIST/python/backends"
# config/agents/*.json + coordinator.json — SwarmFactory loads these relative to
# the package root (dist/python/config) at sidecar startup.
cp -R "$ROOT/ccc_config"                      "$DIST/python/config"
cp "$ROOT/ccc_scripts/rag-ingest-server.py"   "$DIST/python/scripts/"
cp "$ROOT/ccc_inf/orchestration/requirements.txt" "$DIST/python/requirements.txt"
find "$DIST/python" -type d -name '__pycache__' -prune -exec rm -rf {} +
find "$DIST/python" -type d -name 'tests'        -prune -exec rm -rf {} +
find "$DIST/python" -type f \( -name 'test_*.py' -o -name '*_test.py' \) -delete

# ── Node launcher + its deps ─────────────────────────────────────────────────
# cofiswarm-desktop.mjs resolves pkgRoot = <its dir>/..  then loads <pkgRoot>/dist/*, so it
# must sit at the ROOT of dist/ (NOT dist/bin/) for the standalone tree to run.
# license.mjs (imported) + pubkey.pem (read at <here>/pubkey.pem) travel with it.
cp "$ROOT/ccc_scripts/bin/cofiswarm-desktop.mjs"           "$DIST/cofiswarm-desktop.mjs"
cp "$ROOT/ccc_scripts/bin/stack-ports.mjs"                 "$DIST/stack-ports.mjs"
cp "$ROOT/ccc_scripts/bin/license.mjs"          "$DIST/license.mjs"
cp "$ROOT/ccc_scripts/bin/cofiswarm-desktop-uninstall.mjs" "$DIST/cofiswarm-desktop-uninstall.mjs"
cp "$ROOT/ccc_scripts/bin/pubkey.pem"           "$DIST/pubkey.pem"

# One-command installer for the standalone dist/ (chmod + venv + preflight).
cp "$ROOT/ccc_scripts/dist-install.sh"  "$DIST/install.sh"
chmod +x "$DIST/install.sh"

# Install instructions for whoever runs the compiled dist/.
cp "$ROOT/ccc_scripts/dist-INSTALL.md" "$DIST/INSTALL.md"
# The desktop EULA ships with the product.
cp "$ROOT/legal/LICENSE-DESKTOP.md" "$DIST/LICENSE-DESKTOP.md"

echo "[stage-dist] staged web + configs + python + launcher + install.sh + INSTALL.md + LICENSE into $DIST"
