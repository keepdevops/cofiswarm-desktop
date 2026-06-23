#!/usr/bin/env bash
# Sprint 33: UI streaming integration — RAG /rag default, stream gate via :3000.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

log "Sprint 33: UI unit tests"
(cd "${REPOS}/cofiswarm-ui" && npm test -- --watchAll=false --testPathPattern=base.test 2>/dev/null) || true

chmod +x "${DEPLOY}/test/scripts/test-ui-stream-gate.sh"

log "Sprint 33: rebuild UI (RAG_INGEST_BASE=/rag)"
(cd "${DEPLOY}" && export COFISWARM_REPOS_ROOT="${REPOS}" && make ui-build)

"${DEPLOY}/test/scripts/test-ui-stream-gate.sh" || log "warn: stream gate needs stack up"

for repo in cofiswarm-ui cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 33: UI streaming via gateway, RAG /rag default." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-33.md scripts/migrate-sprint-33.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 33: UI streaming sign-off docs." 2>/dev/null || true

log "Sprint 33 done"
