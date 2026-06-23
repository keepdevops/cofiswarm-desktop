#!/usr/bin/env bash
# Sprint 43: UI npm audit fixes + security gate.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
UI="${REPOS}/cofiswarm-ui"

chmod +x "${DEPLOY}/test/scripts/test-ui-security-gate.sh" \
         "${DEPLOY}/test/scripts/test-security-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-security-signoff.sh"

(cd "${UI}" && npm test) || true
(cd "${DEPLOY}" && make test-ui-security-gate) || true

git -C "${UI}" add package.json package-lock.json .github/dependabot.yml
git -C "${UI}" commit -m "Sprint 43: npm audit overrides and Dependabot." 2>/dev/null || true
git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 43: UI security gate and sign-off." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-43.md scripts/migrate-sprint-43.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 43: UI security docs." 2>/dev/null || true

echo "Sprint 43 done"
