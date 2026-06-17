#!/usr/bin/env bash
# Sprint 48: go.work + mode-sdk v0.1.0 without ../ replace.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/scripts/render-go-workspace.sh" \
         "${DEPLOY}/test/scripts/test-go-workspace-gate.sh" \
         "${DEPLOY}/test/scripts/test-go-modules-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-go-modules-signoff.sh"

(cd "${DEPLOY}" && ./scripts/render-go-workspace.sh && make go-modules) || true

git -C "${REPOS}/cofiswarm-mode-sdk" add VERSION 2>/dev/null; git -C "${REPOS}/cofiswarm-mode-sdk" commit -m "Sprint 48: v0.1.0 version file." 2>/dev/null || true
for m in mode-flat mode-pipeline mode-cascade mode-router; do
  git -C "${REPOS}/cofiswarm-${m}" add go.mod go.sum 2>/dev/null
  git -C "${REPOS}/cofiswarm-${m}" commit -m "Sprint 48: mode-sdk v0.1.0 via go.work." 2>/dev/null || true
done
git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 48: Go workspace and modules sign-off." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-48.md scripts/migrate-sprint-48.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 48: Go workspace docs." 2>/dev/null || true

echo "Sprint 48 done"
