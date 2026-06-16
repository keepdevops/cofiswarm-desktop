#!/usr/bin/env bash
# Sprint 13: wire ~/cofiswarm/fhs + compose stack (cofiswarm-deploy)
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
DEPLOY="${REPOS}/cofiswarm-deploy"
LAUNCHER="${REPOS}/cofiswarm-launcher"
RAG="${REPOS}/cofiswarm-rag"

log() { printf '==> %s\n' "$*"; }

log "Sprint 13: cofiswarm-deploy FHS + compose wire-up"

mkdir -p "${DEPLOY}/compose/profiles" "${DEPLOY}/compose/migrations" \
         "${DEPLOY}/config/profiles" "${DEPLOY}/systemd" \
         "${DEPLOY}/test/gates"

# migrations for pgvector
[[ -f "${RAG}/migrations/001_init.sql" ]] && \
  cp "${RAG}/migrations/001_init.sql" "${DEPLOY}/compose/migrations/"

cat > "${DEPLOY}/compose/stack.yml" <<'YAML'
# Cofiswarm stack — Docker services with FHS bind mounts where applicable.
# Host infer + Go control plane: scripts/stack-up.sh (Metal / llama-server on host).
name: cofiswarm

x-fhs-volumes: &fhs-volumes
  - ${COFISWARM_FHS_ROOT:?}/etc/cofiswarm:/etc/cofiswarm:ro
  - ${COFISWARM_FHS_ROOT}/var/lib/cofiswarm:/var/lib/cofiswarm
  - ${COFISWARM_FHS_ROOT}/var/log/cofiswarm:/var/log/cofiswarm
  - ${COFISWARM_FHS_ROOT}/run/cofiswarm:/run/cofiswarm

services:
  pgvector:
    image: pgvector/pgvector:pg16
    container_name: cofiswarm-pgvector
    profiles: ["8gb", "16gb", "32gb"]
    restart: unless-stopped
    environment:
      POSTGRES_USER: matrix
      POSTGRES_PASSWORD: matrix
      POSTGRES_DB: matrix_rag
    ports:
      - "5433:5432"
    volumes:
      - pgvector_data:/var/lib/postgresql/data
      - ./migrations:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U matrix -d matrix_rag"]
      interval: 5s
      timeout: 3s
      retries: 10

  # Optional UI container — build from cofiswarm-ui when enabled.
  ui:
    image: nginx:alpine
    container_name: cofiswarm-ui-stub
    profiles: ["16gb", "32gb"]
    ports:
      - "3000:80"
    volumes:
      - ../config/gateway/nginx-stub.conf:/etc/nginx/conf.d/default.conf:ro
    extra_hosts:
      - "host.docker.internal:host-gateway"
    restart: unless-stopped

volumes:
  pgvector_data:
YAML

cat > "${DEPLOY}/config/gateway/nginx-stub.conf" <<'NGINX'
server {
  listen 80;
  location / { return 200 'cofiswarm-ui stub — wire cofiswarm-ui build in Sprint 14\n'; add_header Content-Type text/plain; }
  location /api/ { proxy_pass http://host.docker.internal:3002; }
}
NGINX

cat > "${DEPLOY}/compose/profiles/8gb.yml" <<'YAML'
# 8 GB — scout + gemma2b on host; pgvector only in compose.
services:
  pgvector:
    profiles: ["8gb"]
YAML

cat > "${DEPLOY}/compose/profiles/16gb.yml" <<'YAML'
# 16 GB — default dev profile (5 server_groups from swarm-config).
services:
  pgvector:
    profiles: ["16gb"]
  ui:
    profiles: ["16gb"]
YAML

cat > "${DEPLOY}/compose/profiles/32gb.yml" <<'YAML'
# 32 GB — full roster + UI stub.
services:
  pgvector:
    profiles: ["32gb"]
  ui:
    profiles: ["32gb"]
YAML

cat > "${DEPLOY}/config/profiles/8gb.env" <<'ENV'
COFISWARM_PROFILE=8gb
COFISWARM_ACTIVE_SERVER_GROUPS=gemma2b
ENV

cat > "${DEPLOY}/config/profiles/16gb.env" <<'ENV'
COFISWARM_PROFILE=16gb
COFISWARM_ACTIVE_SERVER_GROUPS=coder7b,llama8b,gemma9b,gemma2b,mlx1b
ENV

cat > "${DEPLOY}/config/profiles/32gb.env" <<'ENV'
COFISWARM_PROFILE=32gb
COFISWARM_ACTIVE_SERVER_GROUPS=coder7b,llama8b,gemma9b,gemma2b,mlx1b
ENV

cat > "${DEPLOY}/.env.example" <<'ENV'
# Copy to .env and customize.
COFISWARM_FHS_ROOT=~/cofiswarm/fhs
COFISWARM_REPOS_ROOT=~/cofiswarm/repos
COFISWARM_PROFILE=16gb
MATRIX_BIND_HOST=127.0.0.1
MATRIX_CASCADE_AGENT_DEADLINE_SECS=90
RAG_DSN=postgresql://matrix:matrix@127.0.0.1:5433/matrix_rag
ENV

# render-config: also sync profile env + mode yamls
cat > "${DEPLOY}/scripts/render-config.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[[ -f "${ROOT}/.env" ]] && set -a && source "${ROOT}/.env" && set +a
FHS="${COFISWARM_FHS_ROOT:-$HOME/cofiswarm/fhs}"
FHS="${FHS/#\~/$HOME}"
REPOS="${COFISWARM_REPOS_ROOT:-$HOME/cofiswarm/repos}"
REPOS="${REPOS/#\~/$HOME}"
PROFILE="${COFISWARM_PROFILE:-16gb}"
CFG_REPO="${REPOS}/cofiswarm-config"

install -d "${FHS}/etc/cofiswarm/config/agents" \
         "${FHS}/etc/cofiswarm/profiles" \
         "${FHS}/var/lib/cofiswarm/dispatch/sessions" \
         "${FHS}/var/lib/cofiswarm/dispatch/history" \
         "${FHS}/var/lib/cofiswarm/rag/index" \
         "${FHS}/var/lib/cofiswarm/observer/plugins" \
         "${FHS}/var/log/cofiswarm/agent_logs" \
         "${FHS}/run/cofiswarm"

if [[ -d "${CFG_REPO}/config/agents" ]]; then
  cp -R "${CFG_REPO}/config/agents/." "${FHS}/etc/cofiswarm/config/agents/"
elif [[ -d "${CFG_REPO}/agents" ]]; then
  cp -R "${CFG_REPO}/agents/." "${FHS}/etc/cofiswarm/config/agents/"
fi
[[ -f "${CFG_REPO}/config/coordinator.json" ]] && \
  cp "${CFG_REPO}/config/coordinator.json" "${FHS}/etc/cofiswarm/config/"
[[ -f "${CFG_REPO}/coordinator.json" ]] && \
  cp "${CFG_REPO}/coordinator.json" "${FHS}/etc/cofiswarm/config/"

if [[ -f "${CFG_REPO}/scripts/build_swarm_config.py" ]]; then
  python3 "${CFG_REPO}/scripts/build_swarm_config.py" --root "${CFG_REPO}"
  cp "${CFG_REPO}/swarm-config.json" "${FHS}/etc/cofiswarm/config/swarm-config.json"
elif [[ -f "${FHS}/etc/cofiswarm/config/swarm-config.json" ]]; then
  echo "keep existing swarm-config.json"
else
  echo "warn: no cofiswarm-config build script" >&2
fi

if [[ -f "${ROOT}/config/profiles/${PROFILE}.env" ]]; then
  cp "${ROOT}/config/profiles/${PROFILE}.env" "${FHS}/etc/cofiswarm/profiles/active.env"
fi

# Mirror per-service configs from repos when present
for svc in slot-manager kvpool agent-registry dispatch mode-flat mode-pipeline mode-cascade mode-router; do
  src="${REPOS}/cofiswarm-${svc}/test/standalone/etc/cofiswarm/${svc}"
  [[ -d "$src" ]] && install -d "${FHS}/etc/cofiswarm/${svc}" && cp -R "${src}/." "${FHS}/etc/cofiswarm/${svc}/" 2>/dev/null || true
done

echo "rendered → ${FHS}/etc/cofiswarm/ (profile=${PROFILE})"
SH
chmod +x "${DEPLOY}/scripts/render-config.sh"

cat > "${DEPLOY}/scripts/stack-up.sh" <<'SH'
#!/usr/bin/env bash
# Start compose profile + host control-plane binaries (FHS paths).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
[[ -f .env ]] && set -a && source .env && set +a
FHS="${COFISWARM_FHS_ROOT:-$HOME/cofiswarm/fhs}"
FHS="${FHS/#\~/$HOME}"
REPOS="${COFISWARM_REPOS_ROOT:-$HOME/cofiswarm/repos}"
REPOS="${REPOS/#\~/$HOME}"
PROFILE="${COFISWARM_PROFILE:-16gb}"
export COFISWARM_FHS_ROOT="$FHS"
export COFISWARM_VAR_LIB="${FHS}/var/lib"
export COFISWARM_ETC="${FHS}/etc"
export COFISWARM_VAR_LOG="${FHS}/var/log"
export COFISWARM_RUN_ROOT="${FHS}/run/cofiswarm"
export COFISWARM_SWARM_CONFIG="${FHS}/etc/cofiswarm/config/swarm-config.json"
export COFISWARM_COORDINATOR_CONFIG="${FHS}/etc/cofiswarm/config/coordinator.json"
export RAG_DSN="${RAG_DSN:-postgresql://matrix:matrix@127.0.0.1:5433/matrix_rag}"

"${ROOT}/scripts/render-config.sh"

echo "==> docker compose profile ${PROFILE}"
export COFISWARM_FHS_ROOT="$FHS"
docker compose -f compose/stack.yml -f "compose/profiles/${PROFILE}.yml" --profile "$PROFILE" up -d

LOGDIR="${FHS}/var/log/cofiswarm/host-services"
mkdir -p "$LOGDIR" "${COFISWARM_RUN_ROOT}"

start_svc() {
  local name="$1" bin="$2" args="${3:-}"
  [[ -x "$bin" ]] || { echo "skip: $name (no binary $bin)"; return 0; }
  if [[ -f "${COFISWARM_RUN_ROOT}/${name}.pid" ]] && kill -0 "$(cat "${COFISWARM_RUN_ROOT}/${name}.pid")" 2>/dev/null; then
    echo "running: $name"
    return 0
  fi
  nohup "$bin" $args >>"${LOGDIR}/${name}.log" 2>&1 &
  echo $! > "${COFISWARM_RUN_ROOT}/${name}.pid"
  echo "started: $name pid=$(cat "${COFISWARM_RUN_ROOT}/${name}.pid")"
}

start_svc dispatch    "${REPOS}/cofiswarm-dispatch/bin/cofiswarm-dispatch" \
  "-listen :8010 -state ${FHS}/var/lib/cofiswarm/dispatch"
start_svc agent-registry "${REPOS}/cofiswarm-agent-registry/bin/cofiswarm-agent-registry" \
  "-swarm-config ${COFISWARM_SWARM_CONFIG} -state ${FHS}/var/lib/cofiswarm/agent-registry/overrides.json"
start_svc slot-manager "${REPOS}/cofiswarm-slot-manager/bin/cofiswarm-slot-manager" \
  "-config ${FHS}/etc/cofiswarm/slot-manager/endpoints.json"
start_svc kvpool      "${REPOS}/cofiswarm-kvpool/bin/cofiswarm-kvpool"
start_svc zmq-bridge  "${REPOS}/cofiswarm-zmq-bridge/bin/cofiswarm-zmq-bridge" \
  "-topics ${REPOS}/cofiswarm-zmq-bridge/spec/topics.yaml"
for m in mode-flat:8021 mode-pipeline:8022 mode-cascade:8023 mode-router:8024; do
  role="${m%%:*}"; port="${m##*:}"
  start_svc "$role" "${REPOS}/cofiswarm-${role}/bin/cofiswarm-${role}" \
    "-config ${FHS}/etc/cofiswarm/${role}/${role}.yaml"
done

echo "==> stack up complete (profile=${PROFILE})"
SH
chmod +x "${DEPLOY}/scripts/stack-up.sh"

cat > "${DEPLOY}/scripts/stack-down.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
[[ -f .env ]] && set -a && source .env && set +a
FHS="${COFISWARM_FHS_ROOT:-$HOME/cofiswarm/fhs}"
FHS="${FHS/#\~/$HOME}"
PROFILE="${COFISWARM_PROFILE:-16gb}"
RUN="${FHS}/run/cofiswarm"

for pidf in "${RUN}"/*.pid; do
  [[ -f "$pidf" ]] || continue
  pid=$(cat "$pidf")
  kill "$pid" 2>/dev/null && echo "stopped pid=$pid" || true
  rm -f "$pidf"
done

export COFISWARM_FHS_ROOT="$FHS"
docker compose -f compose/stack.yml -f "compose/profiles/${PROFILE}.yml" --profile "$PROFILE" down
echo "stack down"
SH
chmod +x "${DEPLOY}/scripts/stack-down.sh"

cat > "${DEPLOY}/systemd/cofiswarm.target" <<'UNIT'
[Unit]
Description=Cofiswarm stack (host services + compose profile)
After=network-online.target docker.service
Wants=network-online.target

[Install]
WantedBy=multi-user.target
UNIT

cp "${MONO}/docs/sprints/SCALE-0.md" "${DEPLOY}/test/gates/SCALE-0.md" 2>/dev/null || \
  cp "${REPOS}/cofiswarm-e2e/test/gates/SCALE-0.md" "${DEPLOY}/test/gates/" 2>/dev/null || true

cat > "${DEPLOY}/test/scripts/test-scale0-gate.sh" <<'SH'
#!/usr/bin/env bash
# SCALE-0 gate: FHS layout + render-config + compose config validate.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FHS="${COFISWARM_FHS_ROOT:-$HOME/cofiswarm/fhs}"
FHS="${FHS/#\~/$HOME}"
[[ -f "${ROOT}/.env" ]] && set -a && source "${ROOT}/.env" && set +a

for d in \
  "${FHS}/etc/cofiswarm/config" \
  "${FHS}/var/lib/cofiswarm/dispatch/sessions" \
  "${FHS}/var/lib/cofiswarm/models" \
  "${FHS}/var/log/cofiswarm" \
  "${FHS}/run/cofiswarm"; do
  [[ -d "$d" ]] || { echo "missing FHS dir: $d"; exit 1; }
done

for f in swarm-config.json coordinator.json; do
  [[ -f "${FHS}/etc/cofiswarm/config/${f}" ]] || { echo "missing ${f}"; exit 1; }
done

"${ROOT}/scripts/render-config.sh"

export COFISWARM_FHS_ROOT="$FHS"
PROFILE="${COFISWARM_PROFILE:-16gb}"
docker compose -f "${ROOT}/compose/stack.yml" \
  -f "${ROOT}/compose/profiles/${PROFILE}.yml" \
  --profile "$PROFILE" config >/dev/null

# Best-effort pressure probe (coordinator legacy or slot-manager)
if curl -sf --max-time 2 http://127.0.0.1:8013/api/pressure >/dev/null; then
  echo "pressure: slot-manager :8013"
elif curl -sf --max-time 2 http://127.0.0.1:8000/api/pressure >/dev/null; then
  echo "pressure: coordinator legacy :8000"
else
  echo "pressure: skip (no service)"
fi

date -u +"%Y-%m-%dT%H:%MZ" > "${FHS}/var/lib/cofiswarm/deploy/scale0.completed"
echo "ok: SCALE-0 gate — FHS wired, render-config, compose valid"
SH
chmod +x "${DEPLOY}/test/scripts/test-scale0-gate.sh"

install -d "${FHS}/var/lib/cofiswarm/deploy"

cat > "${DEPLOY}/Makefile" <<'MK'
ROLE := deploy
.PHONY: test render-config compose-config stack-up stack-down test-scale0-gate
test: test-standalone-layout test-scale0-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh $(ROLE)
render-config:
	./scripts/render-config.sh
compose-config:
	@set -a && [ -f .env ] && . ./.env; set +a; \
	export COFISWARM_FHS_ROOT="$${COFISWARM_FHS_ROOT:-$$HOME/cofiswarm/fhs}"; \
	docker compose -f compose/stack.yml -f compose/profiles/$${COFISWARM_PROFILE:-16gb}.yml \
	  --profile $${COFISWARM_PROFILE:-16gb} config >/dev/null && echo ok: compose config
stack-up:
	./scripts/stack-up.sh
stack-down:
	./scripts/stack-down.sh
test-scale0-gate:
	./test/scripts/test-scale0-gate.sh
MK

cat > "${DEPLOY}/README.md" <<'MD'
# cofiswarm-deploy

Stack orchestration — FHS config render + compose profiles + host service launcher.

## Quick start

```bash
cp .env.example .env
make render-config
make compose-config
make stack-up      # docker pgvector + host Go services
make stack-down
```

## FHS mounts (Sprint 13)

| Host path | Consumers |
|-----------|-----------|
| `~/cofiswarm/fhs/etc/cofiswarm` | all services (`:ro` in compose) |
| `~/cofiswarm/fhs/var/lib/cofiswarm` | dispatch, rag, slot-manager, models |
| `~/cofiswarm/fhs/var/log/cofiswarm` | infer, agent_logs |
| `~/cofiswarm/fhs/run/cofiswarm` | zmq-bridge, host service PIDs |

## Profiles

| Profile | Compose | Host infer |
|---------|---------|------------|
| `8gb` | pgvector | gemma2b (scout) |
| `16gb` | pgvector + ui stub | full server_groups |
| `32gb` | pgvector + ui stub | full roster |

Gate: `make test` → SCALE-0 (`test/gates/SCALE-0.md`).
MD

# Ensure .env exists for gate
[[ -f "${DEPLOY}/.env" ]] || cp "${DEPLOY}/.env.example" "${DEPLOY}/.env"

# Point launcher at deploy stack (optional sync)
if [[ -d "${LAUNCHER}" ]]; then
  cat > "${LAUNCHER}/spec/deploy-compose.md" <<MD
# Deploy compose (Sprint 13)

Use \`cofiswarm-deploy\` as SoT:

\`\`\`bash
cd ~/cofiswarm/repos/cofiswarm-deploy && make stack-up
\`\`\`
MD
fi

log "running SCALE-0 gate"
(cd "${DEPLOY}" && make test)

log "Sprint 13 done"
