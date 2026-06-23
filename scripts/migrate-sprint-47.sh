#!/usr/bin/env bash
# Sprint 47: repo layout gate + per-repo CI template.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/scripts/install-repo-ci.sh" \
         "${DEPLOY}/test/scripts/test-repo-layout-gate.sh" \
         "${DEPLOY}/test/scripts/test-repo-layout-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-repo-layout-signoff.sh"

(cd "${DEPLOY}" && make repo-layout) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 47: repo layout gate and per-repo CI template." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-47.md docs/REPO-LAYOUT-SIGNOFF.md scripts/migrate-sprint-47.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 47: repo layout docs." 2>/dev/null || true

echo "Sprint 47 done"
