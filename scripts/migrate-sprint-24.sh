#!/usr/bin/env bash
# Sprint 24: SSE streaming infer (flat) dispatch → mode plugin.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 24: rebuild mode-sdk + dispatch + mode-flat"
(cd "${REPOS}/cofiswarm-mode-sdk" && go test ./...)
(cd "${REPOS}/cofiswarm-dispatch" && CGO_ENABLED=0 go build -o bin/cofiswarm-dispatch ./cmd/cofiswarm-dispatch)
(cd "${REPOS}/cofiswarm-mode-flat" && CGO_ENABLED=0 go build -o bin/cofiswarm-mode-flat ./cmd/cofiswarm-mode-flat)

chmod +x "${DEPLOY}/test/scripts/test-architect-stream-gate.sh"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-24.md" <<'MD'
# Post-migration Sprint 24 — SSE streaming infer (flat)

`POST /api/architect/stream` relays to mode-flat `POST /v1/execute/stream`, which streams llama-server SSE as cofiswarm token events.

```bash
CGO_ENABLED=0 make build-dispatch
cd cofiswarm-mode-flat && CGO_ENABLED=0 go build -o bin/cofiswarm-mode-flat ./cmd/cofiswarm-mode-flat
make up
make test-architect-stream-gate
```

Other modes fall back to sync execute + stub tokenization on stream failure.
MD

for repo in cofiswarm-mode-sdk cofiswarm-dispatch cofiswarm-mode-flat cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 24: flat mode SSE streaming infer." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-24.md scripts/migrate-sprint-24.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 24: streaming infer documentation." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

log "Sprint 24 done (run make test-architect-stream-gate after make up)"
