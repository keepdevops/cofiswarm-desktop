#!/usr/bin/env bash
# Sprint 36: migration sign-off — pin repos, gate, render doc.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/scripts/pin-repos.sh" \
         "${DEPLOY}/test/scripts/test-repos-pins-gate.sh" \
         "${DEPLOY}/test/scripts/test-migration-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-migration-signoff.sh"

log "Sprint 36: pin repos"
"${DEPLOY}/scripts/pin-repos.sh"

log "Sprint 36: migration signoff gate"
"${DEPLOY}/test/scripts/test-migration-signoff-gate.sh"

log "Sprint 36: render signoff doc"
"${DEPLOY}/test/scripts/render-migration-signoff.sh"

for repo in cofiswarm-gateway cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 36: migration sign-off pins and gateway archived." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/MIGRATION-SIGNOFF.md docs/POST-MIGRATION-SPRINT-36.md scripts/migrate-sprint-36.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 36: migration sign-off document." 2>/dev/null || true

log "Sprint 36 done — migration track complete"
