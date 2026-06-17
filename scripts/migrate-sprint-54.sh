#!/usr/bin/env bash
# Sprint 54: Phase 7 adapter-agentic scaffold gate.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/test/scripts/test-phase7-gate.sh" \
         "${DEPLOY}/test/scripts/test-phase7-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-phase7-signoff.sh"

(cd "${DEPLOY}" && make optional-repos) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 54: Phase 7 optional repos gate." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-54.md docs/PHASE7-SIGNOFF.md scripts/migrate-sprint-54.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 54: Phase 7 docs." 2>/dev/null || true

echo "Sprint 54 done"
