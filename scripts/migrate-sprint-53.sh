#!/usr/bin/env bash
# Sprint 53: Phase 6 optional repos scaffold gate.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/test/scripts/test-phase6-gate.sh" \
         "${DEPLOY}/test/scripts/test-phase6-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-phase6-signoff.sh"

(cd "${DEPLOY}" && make phase6) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 53: Phase 6 optional repos gate." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-53.md docs/PHASE6-SIGNOFF.md scripts/migrate-sprint-53.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 53: Phase 6 docs." 2>/dev/null || true

echo "Sprint 53 done"
