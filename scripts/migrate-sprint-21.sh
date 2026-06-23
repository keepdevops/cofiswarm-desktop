#!/usr/bin/env bash
# Sprint 21: configure gate + mode-sdk infer + SCALE-0 sign-off doc.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
DEPLOY="${REPOS}/cofiswarm-deploy"
export PATH="${HOME}/.local/go/bin:${PATH}"

log() { printf '==> %s\n' "$*"; }

log "Sprint 21: mode-sdk infer + rebuild mode plugins"
(cd "${REPOS}/cofiswarm-mode-sdk" && go test ./... )
for m in mode-flat mode-pipeline mode-cascade mode-router; do
  (cd "${REPOS}/cofiswarm-${m}" && CGO_ENABLED=0 go build -o "bin/cofiswarm-${m}" "./cmd/cofiswarm-${m}")
done

chmod +x "${DEPLOY}/scripts/detect-llama-server.sh" \
         "${DEPLOY}/test/scripts/test-configure-gate.sh" \
         "${DEPLOY}/test/scripts/test-configure-live.sh"

if [[ -f "${DEPLOY}/.env" ]] && ! grep -q '^MATRIX_LLAMA_SERVER=' "${DEPLOY}/.env" 2>/dev/null; then
  if bin="$("${DEPLOY}/scripts/detect-llama-server.sh" 2>/dev/null)"; then
    echo "MATRIX_LLAMA_SERVER=${bin}" >> "${DEPLOY}/.env"
    log "appended MATRIX_LLAMA_SERVER to .env"
  fi
fi

log "Sprint 21: gates (stack must be up)"
"${DEPLOY}/test/scripts/test-configure-gate.sh"
CGO_ENABLED=0 make -C "${DEPLOY}" build-modes

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-21.md" <<'MD'
# Post-migration Sprint 21 — configure + infer + SCALE-0

## 1. Configure (live llama)

```bash
# .env
MATRIX_LLAMA_SERVER=/path/to/llama-server   # or: ./scripts/detect-llama-server.sh
make up
make test-configure-gate
CONFIGURE_LIVE=1 make test-configure-live   # 1–4 min spawn
make test-scale0-probe                      # llama endpoints ok: true
```

## 2. Mode infer (Sprint 21)

Mode plugins call `POST /v1/chat/completions` on agent ports when llama is healthy.
Response `meta.infer: true` (else `stub` + `infer_error`).

```bash
CGO_ENABLED=0 make build-modes
make up
make test-scale0-workload   # notes: infer when configured
```

## 3. SCALE-0 sign-off

See `docs/sprints/SCALE-0.md` — fill P2/P4 after configure; advance SCALE-1 when `infer` passes.
MD

for repo in cofiswarm-mode-sdk cofiswarm-mode-flat cofiswarm-mode-pipeline cofiswarm-mode-cascade cofiswarm-mode-router cofiswarm-deploy; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 21: mode infer execution and configure gates." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-21.md docs/sprints/SCALE-0.md scripts/migrate-sprint-21.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 21: SCALE-0 sign-off and configure documentation." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

log "Sprint 21 done"
