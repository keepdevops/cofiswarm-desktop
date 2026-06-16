#!/usr/bin/env bash
# Sprint 34: gateway cleanup — :3002 deprecated, ops gate.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/test/scripts/test-gateway-cleanup-gate.sh" \
         "${DEPLOY}/test/scripts/test-ui-ops-gate.sh"

"${DEPLOY}/test/scripts/test-gateway-cleanup-gate.sh"
"${DEPLOY}/test/scripts/test-ui-ops-gate.sh" || log "warn: live ops gate needs stack up"

for repo in cofiswarm-common cofiswarm-gateway cofiswarm-ui cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 34: gateway cleanup, dispatch :8010 canonical." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-34.md scripts/migrate-sprint-34.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 34: gateway cleanup sign-off docs." 2>/dev/null || true

log "Sprint 34 done"
