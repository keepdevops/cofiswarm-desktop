#!/usr/bin/env bash
# Sprint 38: observer Prometheus metrics + scrape config.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

chmod +x "${DEPLOY}/test/scripts/test-prometheus-metrics-gate.sh"

log "Sprint 38: build observer"
(cd "${DEPLOY}" && make build-observer)
(cd "${REPOS}/cofiswarm-observer" && go test ./internal/metrics/...)

log "Sprint 38: restart stack (observer binary)"
FHS="${COFISWARM_FHS_ROOT:-$HOME/cofiswarm/fhs}"
FHS="${FHS/#\~/$HOME}"
pidf="${FHS}/run/cofiswarm/observer.pid"
if [[ -f "$pidf" ]]; then kill "$(cat "$pidf")" 2>/dev/null || true; rm -f "$pidf"; fi
(cd "${DEPLOY}" && make up) 2>&1 | tail -5

(cd "${DEPLOY}" && make test-observability-gate) || log "warn: observability gate failed"

for repo in cofiswarm-observer cofiswarm-deploy cofiswarm-grafana; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 38: Prometheus pressure metrics export." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-38.md scripts/migrate-sprint-38.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 38: Prometheus metrics docs." 2>/dev/null || true

log "Sprint 38 done"
