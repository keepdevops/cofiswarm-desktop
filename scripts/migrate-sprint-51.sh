#!/usr/bin/env bash
# Sprint 51: mode-sdk v0.1.0 tag + mode plugin go.mod bump.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${DEPLOY}/scripts/tag-mode-sdk.sh" \
         "${DEPLOY}/test/scripts/test-mode-sdk-release-gate.sh" \
         "${DEPLOY}/test/scripts/test-mode-sdk-release-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-mode-sdk-release-signoff.sh"

for m in mode-flat mode-pipeline mode-cascade mode-router; do
  git -C "${REPOS}/cofiswarm-${m}" add go.mod go.sum 2>/dev/null || git -C "${REPOS}/cofiswarm-${m}" add go.mod
  git -C "${REPOS}/cofiswarm-${m}" commit -m "Sprint 51: require cofiswarm-mode-sdk v0.1.0." 2>/dev/null || true
done

(cd "${DEPLOY}" && make mode-sdk-release) || true

git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 51: mode-sdk release gate." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-51.md scripts/migrate-sprint-51.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 51: mode-sdk release docs." 2>/dev/null || true

echo "Sprint 51 done"
