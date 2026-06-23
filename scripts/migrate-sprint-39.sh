#!/usr/bin/env bash
# Sprint 39: observability sign-off — FHS plugins, zmq gate, render doc.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/test/scripts/test-zmq-bridge-gate.sh" \
         "${DEPLOY}/test/scripts/test-observability-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-observability-signoff.sh"

(cd "${DEPLOY}" && make render-config)
(cd "${DEPLOY}" && make test-observability-signoff-gate)
(cd "${DEPLOY}" && make render-observability-signoff)

git -C "${REPOS}/cofiswarm-deploy" add -A
git -C "${REPOS}/cofiswarm-deploy" commit -m "Sprint 39: observability sign-off gates." 2>/dev/null || true
git -C "$MONO" add docs/OBSERVABILITY-SIGNOFF.md docs/POST-MIGRATION-SPRINT-39.md scripts/migrate-sprint-39.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 39: observability sign-off doc." 2>/dev/null || true

log "Sprint 39 done"
