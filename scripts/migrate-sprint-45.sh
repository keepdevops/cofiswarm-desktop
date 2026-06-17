#!/usr/bin/env bash
# Sprint 45: convert + rag-worker in make up.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

chmod +x "${REPOS}/cofiswarm-rag-worker/scripts/run-worker.py" \
         "${DEPLOY}/test/scripts/test-sidecars-gate.sh" \
         "${DEPLOY}/test/scripts/test-sidecars-signoff-gate.sh" \
         "${DEPLOY}/test/scripts/render-sidecars-signoff.sh"

(cd "${DEPLOY}" && CGO_ENABLED=0 make build-convert) || true

git -C "${REPOS}/cofiswarm-common" add ports/well-known.yaml 2>/dev/null || true
git -C "${REPOS}/cofiswarm-common" commit -m "Sprint 45: convert and rag-worker ports." 2>/dev/null || true
git -C "${REPOS}/cofiswarm-rag-worker" add scripts/run-worker.py
git -C "${REPOS}/cofiswarm-rag-worker" commit -m "Sprint 45: RAG queue worker daemon." 2>/dev/null || true
git -C "${DEPLOY}" add -A
git -C "${DEPLOY}" commit -m "Sprint 45: sidecars in stack and sign-off gate." 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-45.md scripts/migrate-sprint-45.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 45: sidecars docs." 2>/dev/null || true

echo "Sprint 45 done"
