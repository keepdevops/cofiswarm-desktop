#!/usr/bin/env bash
# Sprint 19: SCALE-0 workload smoke + configure spawn hardening docs.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 19: rebuild cofiswarm-configure (spawn fix)"
(cd "${REPOS}/cofiswarm-launcher" && go build -o bin/cofiswarm-configure ./cmd/cofiswarm-configure)

log "Sprint 19: SCALE-0 workload gate"
chmod +x "${DEPLOY}/test/scripts/test-scale0-workload.sh" \
         "${DEPLOY}/test/scripts/test-scale0-full.sh"
"${DEPLOY}/test/scripts/test-scale0-full.sh"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-19.md" <<'MD'
# Post-migration Sprint 19 — SCALE-0 workload smoke

```bash
make up
make test-scale0-probe      # pressure → scale0-pressure.json
make test-scale0-workload   # P1 × 4 modes → scale0-workload.json
make test-scale0-full       # layout + probe + workload
```

Configure (UI) before expecting live KV `ok: true` on pressure probe.
MD

for repo in cofiswarm-launcher cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 19: SCALE-0 workload smoke and configure spawn fix." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-19.md docs/sprints/SCALE-0.md scripts/migrate-sprint-19.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 19: SCALE-0 workload documentation." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

log "Sprint 19 done"
