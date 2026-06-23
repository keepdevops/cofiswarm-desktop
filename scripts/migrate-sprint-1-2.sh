#!/usr/bin/env bash
# Sprint 1–2: copy cofiswarmdev files into deploy, common, docs, config repos.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"

log() { printf '==> %s\n' "$*"; }
cp_if() { [[ -e "$1" ]] && cp -R "$1" "$2" || true; }

# --- Sprint 1: deploy ---
DEPLOY="${REPOS}/cofiswarm-deploy"
log "Sprint 1: cofiswarm-deploy"
mkdir -p "${DEPLOY}/compose/profiles" "${DEPLOY}/compose/fragments" \
  "${DEPLOY}/config/gateway" "${DEPLOY}/config/infer-vllm" "${DEPLOY}/config/env" \
  "${DEPLOY}/scripts/legacy" "${DEPLOY}/docs/sprints" "${DEPLOY}/test/scripts"

cp_if "${MONO}/production/docker-compose.prod.yml" "${DEPLOY}/compose/docker-compose.yml"
cp_if "${MONO}/production/Dockerfile" "${DEPLOY}/compose/Dockerfile.ui"
cp_if "${MONO}/production/nginx.conf" "${DEPLOY}/config/gateway/nginx.conf"
cp_if "${MONO}/production/install.sh" "${DEPLOY}/scripts/install-host.sh"
cp_if "${MONO}/production/README.md" "${DEPLOY}/docs/production-notes.md"
cp_if "${MONO}/docker/pgvector/docker-compose.yml" "${DEPLOY}/compose/fragments/pgvector.yml"
cp_if "${MONO}/docker/Dockerfile.metal" "${DEPLOY}/compose/Dockerfile.metal"
cp_if "${MONO}/docker/Dockerfile.dev" "${DEPLOY}/compose/Dockerfile.dev"
cp_if "${MONO}/docker/Dockerfile.vllm-metal" "${DEPLOY}/compose/Dockerfile.vllm-metal"
cp_if "${MONO}/docker/docker-vllm-config.json" "${DEPLOY}/config/infer-vllm/vllm.json"
cp_if "${MONO}/scripts/matrix-env.sh" "${DEPLOY}/config/env/matrix-env.sh.example"
cp_if "${MONO}/scripts/deploy.sh" "${DEPLOY}/scripts/deploy.sh"
cp_if "${MONO}/scripts/rag-docker-compose.sh" "${DEPLOY}/scripts/rag-docker-compose.sh"
for f in "${MONO}"/scripts/cofiswarm-{1,2,3,r2}-*.sh; do
  [[ -f "$f" ]] && cp "$f" "${DEPLOY}/scripts/legacy/" || true
done
cp_if "${MONO}/docs/MIGRATION-SPRINTS.md" "${DEPLOY}/docs/MIGRATION-SPRINTS.md"
cp_if "${MONO}/docs/REPO-STANDARD-LAYOUT.md" "${DEPLOY}/docs/REPO-STANDARD-LAYOUT.md"
cp_if "${MONO}/docs/ML-BOTTLENECKS.md" "${DEPLOY}/docs/ML-BOTTLENECKS.md"
cp_if "${MONO}/docs/sprints" "${DEPLOY}/docs/sprints" 2>/dev/null || true
# flatten if nested sprints/sprints from prior run
if [[ -d "${DEPLOY}/docs/sprints/sprints" ]]; then
  mv "${DEPLOY}/docs/sprints/sprints/"* "${DEPLOY}/docs/sprints/" 2>/dev/null || true
  rmdir "${DEPLOY}/docs/sprints/sprints" 2>/dev/null || true
fi
cp_if "${MONO}/test/scripts/env.sh" "${DEPLOY}/test/scripts/env.sh"
cp_if "${MONO}/test/scripts/assert-layout.sh" "${DEPLOY}/test/scripts/assert-layout.sh"
cp_if "${MONO}/test/scripts/init-standalone.sh" "${DEPLOY}/test/scripts/init-standalone.sh"
cp_if "${MONO}/test/scripts/reset-standalone.sh" "${DEPLOY}/test/scripts/reset-standalone.sh"

cat > "${DEPLOY}/.env.example" <<'ENV'
COFISWARM_FHS_ROOT=~/cofiswarm/fhs
COFISWARM_REPOS_ROOT=~/cofiswarm/repos
MATRIX_CASCADE_AGENT_DEADLINE_SECS=90
MATRIX_BIND_HOST=127.0.0.1
ENV

cat > "${DEPLOY}/scripts/render-config.sh" <<'SCRIPT'
#!/usr/bin/env bash
set -euo pipefail
FHS="${COFISWARM_FHS_ROOT:-$HOME/cofiswarm/fhs}"
CFG_REPO="${COFISWARM_REPOS_ROOT:-$HOME/cofiswarm/repos}/cofiswarm-config"
install -d "${FHS}/etc/cofiswarm/config/agents"
cp -R "${CFG_REPO}/config/agents/." "${FHS}/etc/cofiswarm/config/agents/"
cp "${CFG_REPO}/config/coordinator.json" "${FHS}/etc/cofiswarm/config/"
python3 "${CFG_REPO}/scripts/build_swarm_config.py" --root "${CFG_REPO}"
cp "${CFG_REPO}/swarm-config.json" "${FHS}/etc/cofiswarm/config/swarm-config.json"
cp "${CFG_REPO}/swarm-config.json" "${CFG_REPO}/dist/swarm-config.json"
echo "rendered → ${FHS}/etc/cofiswarm/config/"
SCRIPT
chmod +x "${DEPLOY}/scripts/render-config.sh" "${DEPLOY}/scripts/install-host.sh" 2>/dev/null || chmod +x "${DEPLOY}/scripts/render-config.sh"

cat > "${DEPLOY}/test/scripts/assert-layout-full.sh" <<'SCRIPT'
#!/usr/bin/env bash
set -euo pipefail
REPOS_JSON="$(cd "$(dirname "$0")/../.." && pwd)/repos.json"
python3 - <<'PY'
import json, pathlib, sys
root = pathlib.Path(__file__).resolve().parent if False else pathlib.Path("${REPOS_JSON}")
PY
SCRIPT
# fix assert-layout-full with simpler bash
cat > "${DEPLOY}/test/scripts/assert-layout-full.sh" <<'SCRIPT'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../standalone" && pwd)"
REPOS_JSON="$(cd "$(dirname "$0")/../.." && pwd)/repos.json"
python3 -c "
import json, pathlib, sys
repos = json.load(open('$REPOS_JSON'))['repos']
root = pathlib.Path('$ROOT')
missing = []
for r in repos:
    name = r['name'].replace('cofiswarm-', '')
    for sub in ['etc/cofiswarm', 'var/lib/cofiswarm', 'var/log/cofiswarm']:
        p = root / sub / name
        if name in ('common','stream-sdk','e2e','docs','grafana','models','backend-sdk','observer-sdk','mode-sdk','backend-llama','backend-mlx','backend-vllm','tools','rag-worker','convert','pgvector'):
            continue
        if not p.exists() and not (sub == 'etc/cofiswarm' and name == 'config'):
            missing.append(str(p))
if missing:
    print('missing:', *missing, sep='\n  ')
    sys.exit(1)
print('ok: full standalone layout', len(repos), 'repos')
"
SCRIPT
chmod +x "${DEPLOY}/test/scripts/assert-layout-full.sh"

# --- Sprint 1: common ---
COMMON="${REPOS}/cofiswarm-common"
log "Sprint 1: cofiswarm-common"
mkdir -p "${COMMON}/schemas" "${COMMON}/spec" "${COMMON}/env" "${COMMON}/zmq" "${COMMON}/ports"
cp_if "${MONO}/docs/BACKEND_ROUTING.md" "${COMMON}/spec/backend-routing.md"
cp_if "${MONO}/src/config/coordinatorSchema.js" "${COMMON}/schemas/coordinatorSchema.js"
cp_if "${MONO}/scripts/matrix-env.sh" "${COMMON}/env/matrix-env.sh.reference"

cat > "${COMMON}/ports/well-known.yaml" <<'YAML'
gateway: 3002
ui: 3000
dispatch: 8010
config: 8011
agent_registry: 8012
slot_manager: 8013
kvpool: 8014
orchestrate: 3003
rag: 8001
mode_flat: 8021
mode_pipeline: 8022
mode_cascade: 8023
mode_router: 8024
zmq_control: 5555
zmq_pub: 5556
infer_internal: 8080
YAML

cat > "${COMMON}/zmq/topics.yaml" <<'YAML'
prefix: swarm
topics:
  - swarm.kvpool.evict
  - swarm.kvpool.pressure
  - swarm.slot.erase
  - swarm.slot.pressure
  - swarm.dispatch.session
  - swarm.infer.llama.metrics
  - swarm.infer.mlx.metrics
  - swarm.adapter.opencode.step
YAML

cat > "${COMMON}/env/MATRIX_HOSTS.md" <<'MD'
# MATRIX / COFISWARM host env vars

| Variable | Default | Service |
|----------|---------|---------|
| MATRIX_BIND_HOST | 0.0.0.0 | gateway, dispatch |
| MATRIX_CASCADE_AGENT_DEADLINE_SECS | 90 | dispatch |
| COFISWARM_DISPATCH_HOST | cofiswarm-dispatch | clients |
| COFISWARM_SLOT_MANAGER_HOST | cofiswarm-slot-manager | dispatch, modes |
| COFISWARM_KVPOOL_HOST | cofiswarm-kvpool | dispatch |
| COFISWARM_CONFIG_HOST | cofiswarm-config | all |
MD

# --- Sprint 1: docs ---
DOCS="${REPOS}/cofiswarm-docs"
log "Sprint 1: cofiswarm-docs"
for f in architecture-flow CAPABILITIES HELP APP_ANALYSIS configuration model-management; do
  cp_if "${MONO}/docs/${f}.md" "${DOCS}/${f}.md"
done
cp_if "${MONO}/README.md" "${DOCS}/README-monorepo-legacy.md"
cp_if "${MONO}/docs/REPO-STANDARD-LAYOUT.md" "${DOCS}/REPO-STANDARD-LAYOUT.md"
cp_if "${MONO}/docs/MIGRATION-SPRINTS.md" "${DOCS}/MIGRATION-SPRINTS.md"
cp_if "${MONO}/docs/ML-BOTTLENECKS.md" "${DOCS}/ML-BOTTLENECKS.md"
cp_if "${MONO}/docs/sprints" "${DOCS}/sprints"

# --- Sprint 2: config ---
CFG="${REPOS}/cofiswarm-config"
log "Sprint 2: cofiswarm-config"
mkdir -p "${CFG}/config/agents" "${CFG}/variants" "${CFG}/templates" "${CFG}/schemas" "${CFG}/scripts" "${CFG}/tools" "${CFG}/dist"

cp -R "${MONO}/config/agents/." "${CFG}/config/agents/"
cp "${MONO}/config/coordinator.json" "${CFG}/config/coordinator.json"
cp_if "${MONO}/config/system_cluster.yaml" "${CFG}/system_cluster.yaml"
cp_if "${MONO}/swarm-config.template.json" "${CFG}/templates/swarm-config.template.json"
cp_if "${MONO}/swarm-config-16gb.json" "${CFG}/variants/16gb.json"
cp_if "${MONO}/swarm-config-32gb.json" "${CFG}/variants/32gb.json"
cp_if "${MONO}/swarm-config-highquality.json" "${CFG}/variants/highquality.json"
cp_if "${MONO}/swarm-config-8agents-text-image.json" "${CFG}/variants/8agents-text-image.json"
cp "${MONO}/scripts/build_swarm_config.py" "${CFG}/scripts/build_swarm_config.py"
cp "${MONO}/scripts/migrate_swarm_config.py" "${CFG}/scripts/migrate_swarm_config.py"
cp "${MONO}/scripts/setup-config.sh" "${CFG}/scripts/setup-config.sh"
cp_if "${MONO}/tools/swarmconfig-editor.html" "${CFG}/tools/swarmconfig-editor.html"
cp_if "${MONO}/src/config/thresholds.js" "${CFG}/schemas/thresholds.js"

python3 "${CFG}/scripts/build_swarm_config.py" --root "${CFG}"
cp "${CFG}/swarm-config.json" "${CFG}/dist/swarm-config.json"

# config test standalone
mkdir -p "${CFG}/test/standalone/etc/cofiswarm/config/agents"
cp -R "${CFG}/config/agents/." "${CFG}/test/standalone/etc/cofiswarm/config/agents/"
cp "${CFG}/config/coordinator.json" "${CFG}/test/standalone/etc/cofiswarm/config/"
cp "${CFG}/dist/swarm-config.json" "${CFG}/test/standalone/etc/cofiswarm/config/"

cat > "${CFG}/scripts/validate.sh" <<'SCRIPT'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[[ -d "${ROOT}/config/agents" ]] || { echo "missing config/agents/"; exit 1; }
[[ -f "${ROOT}/config/coordinator.json" ]] || { echo "missing config/coordinator.json"; exit 1; }
python3 "${ROOT}/scripts/build_swarm_config.py" --root "${ROOT}"
echo "ok: config validates"
SCRIPT
chmod +x "${CFG}/scripts/validate.sh" "${CFG}/scripts/setup-config.sh"

# render host FHS
log "render host FHS config"
"${DEPLOY}/scripts/render-config.sh"

log "Sprint 1–2 file migration complete"
