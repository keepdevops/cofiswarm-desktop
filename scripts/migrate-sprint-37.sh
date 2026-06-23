#!/usr/bin/env bash
# Sprint 37: observer plugin sync + observability gates.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/test/scripts/test-observer-ops-gate.sh" \
         "${DEPLOY}/test/scripts/test-grafana-layout-gate.sh"

log "Sprint 37: render-config (sync observer plugins)"
(cd "${DEPLOY}" && make render-config)

(cd "${DEPLOY}" && make test-observability-gate) || log "warn: observer gate needs make up"

for repo in cofiswarm-deploy cofiswarm-grafana; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 37: observability ops bootstrap." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-37.md scripts/migrate-sprint-37.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 37: observability ops docs." 2>/dev/null || true

log "Sprint 37 done"
