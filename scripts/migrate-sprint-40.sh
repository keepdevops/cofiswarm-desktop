#!/usr/bin/env bash
# Sprint 40: v1.1.0 release ops — pin repos, release gate, render doc.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/test/scripts/test-release-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-release-signoff.sh"

log "Sprint 40: pin repos"
"${DEPLOY}/scripts/pin-repos.sh"

log "Sprint 40: release signoff"
(cd "${DEPLOY}" && make render-release-signoff)

git -C "${REPOS}/cofiswarm-deploy" add -A
git -C "${REPOS}/cofiswarm-deploy" commit -m "Sprint 40: v1.1.0 release ops and runbook." 2>/dev/null || true
git -C "$MONO" add docs/DEVICE-RELEASE-SIGNOFF.md docs/POST-MIGRATION-SPRINT-40.md scripts/migrate-sprint-40.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 40: device release sign-off doc." 2>/dev/null || true

log "Sprint 40 done"
