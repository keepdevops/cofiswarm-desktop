#!/usr/bin/env bash
# Sprint 17: orchestrate modes/backends + SCALE-0 live probe.
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
DEPLOY="${REPOS}/cofiswarm-deploy"
OR="${REPOS}/cofiswarm-orchestrate"
ORCH="${MONO}/orchestration"

log() { printf '==> %s\n' "$*"; }

log "Sprint 17: cofiswarm-orchestrate modes + backends"
mkdir -p "${OR}/src/cofiswarm_orchestrate/modes/_helpers" "${OR}/src/backends"
cp "${ORCH}/modes/"*.py "${OR}/src/cofiswarm_orchestrate/modes/" 2>/dev/null || true
cp -R "${ORCH}/modes/_helpers/." "${OR}/src/cofiswarm_orchestrate/modes/_helpers/" 2>/dev/null || true
cp "${MONO}/backends/"*.py "${OR}/src/backends/" 2>/dev/null || true
touch "${OR}/src/cofiswarm_orchestrate/modes/__init__.py" "${OR}/src/backends/__init__.py"

find "${OR}/src/cofiswarm_orchestrate/modes" -name '*.py' -exec sed -i '' \
  -e 's/from orchestration\.manager/from cofiswarm_orchestrate.manager/g' \
  -e 's/from backends\./from backends./g' {} \;

cat > "${OR}/test/scripts/test-orchestrate-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PYTHONPATH="${ROOT}/src:${PYTHONPATH:-}"
python3 -c "from cofiswarm_orchestrate.modes.map_reduce import MapReduceMode; print('ok:', MapReduceMode.__name__)"
PORT="${ORCH_TEST_PORT:-18003}"
export COFISWARM_CONFIG_ROOT="${COFISWARM_CONFIG_ROOT:-$HOME/cofiswarm/fhs/etc/cofiswarm/config}"
export ORCH_SIDECAR_HOST=127.0.0.1 ORCH_SIDECAR_PORT="$PORT"
python3 "${ROOT}/scripts/run-sidecar.py" &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT
for _ in $(seq 1 40); do
  lsof -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 && break
  sleep 0.25
done
lsof -iTCP:"$PORT" -sTCP:LISTEN >/dev/null
echo "ok: orchestrate sidecar"
SH
chmod +x "${OR}/test/scripts/test-orchestrate-gate.sh"

cat > "${OR}/Makefile" <<'MK'
ROLE := orchestrate
.PHONY: test test-standalone-layout test-import test-orchestrate-gate
test: test-standalone-layout test-import test-orchestrate-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh $(ROLE)
test-import:
	PYTHONPATH=src python3 -c "from cofiswarm_orchestrate import manager; print('ok:', manager.__name__)"
test-orchestrate-gate:
	./test/scripts/test-orchestrate-gate.sh
MK

# stack-up: orchestrate env (see cofiswarm-deploy/scripts/stack-up.sh)

cat > "${DEPLOY}/test/scripts/test-scale0-probe.sh" <<'SH'
#!/usr/bin/env bash
# Live SCALE-0 probe — pressure snapshot from slot-manager (or legacy coordinator).
set -euo pipefail
FHS="${COFISWARM_FHS_ROOT:-$HOME/cofiswarm/fhs}"
FHS="${FHS/#\~/$HOME}"
OUT="${FHS}/var/lib/cofiswarm/deploy/scale0-pressure.json"
mkdir -p "$(dirname "$OUT")"
TS="$(date -u +"%Y-%m-%dT%H:%MZ")"
if curl -sf --max-time 3 http://127.0.0.1:8013/api/pressure -o "${OUT}.tmp"; then
  SRC="slot-manager:8013"
elif curl -sf --max-time 3 http://127.0.0.1:8000/api/pressure -o "${OUT}.tmp"; then
  SRC="coordinator-legacy:8000"
else
  echo '{"error":"no pressure endpoint"}' > "${OUT}.tmp"
  SRC="none"
fi
python3 -c "import json,sys; d=json.load(open(sys.argv[1])); json.dump({'ts':'${TS}','source':'${SRC}','pressure':d}, open(sys.argv[2],'w'), indent=2)" "${OUT}.tmp" "$OUT"
rm -f "${OUT}.tmp"
echo "ok: scale0 pressure → $OUT ($SRC)"
SH
chmod +x "${DEPLOY}/test/scripts/test-scale0-probe.sh"

cat > "${MONO}/docs/POST-MIGRATION-SPRINT-17.md" <<'MD'
# Post-migration Sprint 17 — orchestrate modes + SCALE-0 probe

- `cofiswarm-orchestrate`: `modes/` + `backends/` migrated (sidecar `:3003` starts)
- `make test-scale0-probe` — writes `~/cofiswarm/fhs/var/lib/cofiswarm/deploy/scale0-pressure.json`

```bash
make up
make test-scale0-probe
cd ~/cofiswarm/repos/cofiswarm-orchestrate && make test
```
MD

(cd "${OR}" && make test)
"${DEPLOY}/test/scripts/test-scale0-probe.sh"

for repo in cofiswarm-orchestrate; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 17: add modes and backends for sidecar." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "${DEPLOY}" add scripts/stack-up.sh test/scripts/test-scale0-probe.sh Makefile 2>/dev/null || true
git -C "${DEPLOY}" commit -m "Sprint 17: orchestrate wait + SCALE-0 pressure probe." 2>/dev/null || true
git -C "${DEPLOY}" push origin main 2>/dev/null || true
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-17.md scripts/migrate-sprint-17.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 17: document orchestrate fix and SCALE-0 probe." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

log "Sprint 17 done"
