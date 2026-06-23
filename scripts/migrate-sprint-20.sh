#!/usr/bin/env bash
# Sprint 20: dispatch → mode plugin relay (flat/pipeline/cascade/router).
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 20: rebuild cofiswarm-dispatch (mode relay)"
(cd "${REPOS}/cofiswarm-dispatch" && go test ./... && go build -o bin/cofiswarm-dispatch ./cmd/cofiswarm-dispatch)

log "Sprint 20: mode relay gate (stack must be up)"
chmod +x "${DEPLOY}/test/scripts/test-mode-relay-gate.sh"
"${DEPLOY}/test/scripts/test-mode-relay-gate.sh"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-20.md" <<'MD'
# Post-migration Sprint 20 — dispatch mode relay

`POST /api/architect` on dispatch (`:8010`) forwards to mode plugins:

| mode | plugin port |
|------|-------------|
| flat | 8021 |
| pipeline | 8022 |
| cascade | 8023 |
| router | 8024 |

Empty `mode` uses agent-registry `GET /api/modes/active`. Response includes `meta.relay: true` when the plugin answered.

```bash
make up
make test-mode-relay-gate
make test-scale0-workload   # notes: relay (not stub)
```

Mode plugins still return stub envelopes until infer is wired inside mode-sdk execute.
MD

for repo in cofiswarm-dispatch cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 20: dispatch relay to mode plugins." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-20.md scripts/migrate-sprint-20.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 20: dispatch mode relay documentation." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

log "Sprint 20 done"
