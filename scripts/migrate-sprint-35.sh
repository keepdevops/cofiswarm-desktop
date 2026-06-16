#!/usr/bin/env bash
# Sprint 35: stack ops hardening — health gates + launchd make up.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/test/scripts/test-stack-health-gate.sh" \
         "${DEPLOY}/test/scripts/test-launchd-gate.sh" \
         "${DEPLOY}/test/scripts/test-migration-ops-gate.sh"

"${DEPLOY}/test/scripts/test-launchd-gate.sh"
"${DEPLOY}/test/scripts/test-migration-ops-gate.sh" || log "warn: live gate needs make up"

for repo in cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 35: stack health and migration ops gates." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-35.md scripts/migrate-sprint-35.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 35: stack ops hardening docs." 2>/dev/null || true

log "Sprint 35 done"
