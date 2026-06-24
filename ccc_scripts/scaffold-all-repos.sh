#!/usr/bin/env bash
# Scaffold ~/cofiswarm/repos/cofiswarm-* and FHS host layout.
set -euo pipefail

COFISWARM_ROOT="${COFISWARM_ROOT:-$HOME/cofiswarm}"
REPOS_ROOT="${COFISWARM_ROOT}/repos"
FHS_ROOT="${COFISWARM_ROOT}/fhs"
MONOREPO="${MONOREPO:-$HOME/cofiswarmdev}"

REPOS=(
  deploy gateway ui config agent-registry launcher slot-manager kvpool
  observer zmq-bridge dispatch mode-sdk mode-flat mode-pipeline mode-cascade
  mode-router common stream-sdk e2e coordinator proxy infer-llama infer-mlx
  backend-sdk backend-llama backend-mlx orchestrate rag rag-worker convert
  tools matrix-config observer-sdk
  infer-vllm infer-sglang infer-ollama backend-vllm adapter-openai-compat
  adapter-agentic models grafana pgvector docs
)

FHS_ROLES=(
  dispatch slot-manager kvpool agent-registry config launcher observer
  gateway ui orchestrate rag convert zmq-bridge
  infer-llama infer-mlx infer-vllm infer-sglang infer-ollama
  mode-flat mode-pipeline mode-cascade mode-router
  adapter-openai-compat adapter-agentic matrix-config
)

log() { printf '==> %s\n' "$*"; }

scaffold_repo() {
  local role="$1"
  local repo="${REPOS_ROOT}/cofiswarm-${role}"
  log "scaffold cofiswarm-${role}"

  mkdir -p "${repo}"/{configs,deploy/systemd,docs,scripts}
  mkdir -p "${repo}/test"/{unit,integration,fixtures,scripts}
  mkdir -p "${repo}/test/standalone/opt/cofiswarm/${role}/bin"
  mkdir -p "${repo}/test/standalone/etc/cofiswarm/${role}"
  mkdir -p "${repo}/test/standalone/var/lib/cofiswarm/${role}"
  mkdir -p "${repo}/test/standalone/var/log/cofiswarm/${role}"
  mkdir -p "${repo}/test/standalone/run/cofiswarm"

  touch "${repo}/test/standalone/opt/cofiswarm/${role}/bin/.gitkeep"
  touch "${repo}/test/standalone/etc/cofiswarm/${role}/.gitkeep"
  touch "${repo}/test/standalone/var/lib/cofiswarm/${role}/.gitkeep"
  touch "${repo}/test/standalone/var/log/cofiswarm/${role}/.gitkeep"
  touch "${repo}/test/standalone/run/cofiswarm/.gitkeep"

  if [[ -f "${MONOREPO}/test/scripts/env.sh" ]]; then
    cp "${MONOREPO}/test/scripts/env.sh" "${repo}/test/scripts/env.sh"
  fi

  cat > "${repo}/test/scripts/assert-layout.sh" <<'SCRIPT'
#!/usr/bin/env bash
set -euo pipefail
ROLE="${1:?usage: assert-layout.sh <role>}"
ROOT="$(cd "$(dirname "$0")/../standalone" && pwd)"
for dir in \
  "${ROOT}/opt/cofiswarm/${ROLE}" \
  "${ROOT}/etc/cofiswarm/${ROLE}" \
  "${ROOT}/var/lib/cofiswarm/${ROLE}" \
  "${ROOT}/var/log/cofiswarm/${ROLE}" \
  "${ROOT}/run/cofiswarm"; do
  [[ -d "$dir" ]] || { echo "missing: $dir"; exit 1; }
done
echo "ok: standalone layout for ${ROLE}"
SCRIPT
  chmod +x "${repo}/test/scripts/assert-layout.sh"

  if [[ ! -f "${repo}/README.md" ]]; then
    cat > "${repo}/README.md" <<EOF
# cofiswarm-${role}

Cofiswarm component: \`${role}\`.

- Layout: [REPO-STANDARD-LAYOUT](https://github.com/keepdevops/cofiswarmdev/blob/main/docs/REPO-STANDARD-LAYOUT.md)
- Migration: [MIGRATION-SPRINTS](https://github.com/keepdevops/cofiswarmdev/blob/main/docs/MIGRATION-SPRINTS.md)

## FHS paths

| Path | Purpose |
|------|---------|
| \`/etc/cofiswarm/${role}/\` | config |
| \`/var/lib/cofiswarm/${role}/\` | state |
| \`/var/log/cofiswarm/${role}/\` | logs |

## Test

\`\`\`bash
./test/scripts/assert-layout.sh ${role}
\`\`\`
EOF
  fi

  if [[ ! -f "${repo}/Makefile" ]]; then
    cat > "${repo}/Makefile" <<EOF
ROLE := ${role}
.PHONY: test test-standalone-layout
test: test-standalone-layout
test-standalone-layout:
	./test/scripts/assert-layout.sh \$(ROLE)
EOF
  fi

  if [[ ! -f "${repo}/.gitignore" ]]; then
    cat > "${repo}/.gitignore" <<'GITIGNORE'
test/standalone/opt/cofiswarm/*/bin/*
!test/standalone/opt/cofiswarm/**/.gitkeep
test/standalone/var/lib/**/*
!test/standalone/var/lib/**/.gitkeep
test/standalone/var/log/**/*
!test/standalone/var/log/**/.gitkeep
test/standalone/run/**/*
!test/standalone/run/**/.gitkeep
.env
*.log
GITIGNORE
  fi

  if [[ ! -d "${repo}/.git" ]]; then
    git -C "${repo}" init -b main >/dev/null
    git -C "${repo}" add -A
    git -C "${repo}" commit -m "chore: scaffold cofiswarm-${role} directory layout" >/dev/null 2>&1 || true
  fi
}

scaffold_deploy_full() {
  local repo="${REPOS_ROOT}/cofiswarm-deploy"
  log "scaffold deploy full-stack test/standalone"
  for role in "${FHS_ROLES[@]}"; do
    mkdir -p "${repo}/test/standalone/opt/cofiswarm/${role}/bin"
    mkdir -p "${repo}/test/standalone/etc/cofiswarm/${role}"
    mkdir -p "${repo}/test/standalone/var/lib/cofiswarm/${role}"
    mkdir -p "${repo}/test/standalone/var/log/cofiswarm/${role}"
    touch "${repo}/test/standalone/opt/cofiswarm/${role}/bin/.gitkeep" \
          "${repo}/test/standalone/etc/cofiswarm/${role}/.gitkeep" \
          "${repo}/test/standalone/var/lib/cofiswarm/${role}/.gitkeep" \
          "${repo}/test/standalone/var/log/cofiswarm/${role}/.gitkeep"
  done
  mkdir -p "${repo}/test/standalone/etc/cofiswarm"/{config/agents,profiles}
  mkdir -p "${repo}/test/standalone/var/lib/cofiswarm"/{dispatch/sessions,dispatch/history,models/llama,models/mlx,rag/index,observer/plugins,kvpool,slot-manager}
  mkdir -p "${repo}/test/standalone/var/log/cofiswarm/agent_logs"
  mkdir -p "${repo}/test/standalone/run/cofiswarm"
  mkdir -p "${repo}/compose/profiles" "${repo}/grafana/dashboards" "${repo}/systemd" "${repo}/config"
  touch "${repo}/test/standalone/run/cofiswarm/.gitkeep"

  if [[ ! -f "${repo}/repos.json" ]]; then
    cat > "${repo}/repos.json" <<'JSON'
{
  "org": "keepdevops",
  "version": "1.0",
  "repos": []
}
JSON
  fi
}

scaffold_fhs_host() {
  log "scaffold host FHS at ${FHS_ROOT}"
  install -d -m 0750 "${FHS_ROOT}/opt/cofiswarm"
  install -d -m 0750 "${FHS_ROOT}/etc/cofiswarm/config/agents"
  install -d -m 0750 "${FHS_ROOT}/etc/cofiswarm/profiles"
  for role in "${FHS_ROLES[@]}"; do
    install -d -m 0750 "${FHS_ROOT}/etc/cofiswarm/${role}"
    install -d -m 0750 "${FHS_ROOT}/opt/cofiswarm/${role}"
    install -d -m 0750 "${FHS_ROOT}/var/lib/cofiswarm/${role}"
    install -d -m 0750 "${FHS_ROOT}/var/log/cofiswarm/${role}"
  done
  install -d -m 0750 "${FHS_ROOT}/var/lib/cofiswarm/dispatch/sessions"
  install -d -m 0750 "${FHS_ROOT}/var/lib/cofiswarm/dispatch/history"
  install -d -m 0750 "${FHS_ROOT}/var/lib/cofiswarm/models/llama"
  install -d -m 0750 "${FHS_ROOT}/var/lib/cofiswarm/models/mlx"
  install -d -m 0750 "${FHS_ROOT}/var/lib/cofiswarm/rag/index"
  install -d -m 0750 "${FHS_ROOT}/var/lib/cofiswarm/observer/plugins"
  install -d -m 0750 "${FHS_ROOT}/var/log/cofiswarm/agent_logs"
  install -d -m 0750 "${FHS_ROOT}/run/cofiswarm"
}

main() {
  mkdir -p "${REPOS_ROOT}"
  scaffold_fhs_host
  for role in "${REPOS[@]}"; do
    scaffold_repo "${role}"
  done
  scaffold_deploy_full

  # Seed host config from monorepo when present
  if [[ -d "${MONOREPO}/config/agents" ]]; then
    cp -R "${MONOREPO}/config/agents/." "${FHS_ROOT}/etc/cofiswarm/config/agents/" 2>/dev/null || true
  fi
  if [[ -f "${MONOREPO}/config/coordinator.json" ]]; then
    cp "${MONOREPO}/config/coordinator.json" "${FHS_ROOT}/etc/cofiswarm/config/"
  fi
  if [[ -f "${MONOREPO}/scripts/build_swarm_config.py" ]] && [[ -d "${FHS_ROOT}/etc/cofiswarm/config/agents" ]]; then
    python3 "${MONOREPO}/scripts/build_swarm_config.py" \
      -o "${FHS_ROOT}/etc/cofiswarm/config/swarm-config.json" 2>/dev/null || \
    cp "${MONOREPO}/swarm-config.json" "${FHS_ROOT}/etc/cofiswarm/config/" 2>/dev/null || true
  fi

  log "done: ${#REPOS[@]} repos under ${REPOS_ROOT}"
  log "host FHS: ${FHS_ROOT}"
}

main "$@"
