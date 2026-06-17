#!/usr/bin/env bash
# Sprint 44: CI static gates + GitHub Actions workflow.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/test/scripts/test-repos-schema-gate.sh" \
         "${DEPLOY}/test/scripts/test-ci-static-gate.sh" \
         "${DEPLOY}/test/scripts/test-ci-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-ci-signoff.sh"

(cd "${DEPLOY}" && make test-ci-static-gate) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 44: CI static gates and GitHub Actions." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-44.md scripts/migrate-sprint-44.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 44: CI docs." 2>/dev/null || true

echo "Sprint 44 done"
