#!/usr/bin/env bash
# Sprint 12: cofiswarm-e2e + cofiswarm-models
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
SWARM="${FHS}/etc/cofiswarm/config/swarm-config.json"
[[ -f "$SWARM" ]] || SWARM="${MONO}/swarm-config.json"

log() { printf '==> %s\n' "$*"; }

# --- e2e ---
E2E="${REPOS}/cofiswarm-e2e"
log "Sprint 12: cofiswarm-e2e"
mkdir -p "${E2E}/test/scripts" "${E2E}/test/gates" "${E2E}/test/ui-chaos" \
         "${E2E}/test/cpp-legacy"

for f in env.sh init-standalone.sh reset-standalone.sh assert-layout.sh; do
  cp "${MONO}/test/scripts/${f}" "${E2E}/test/scripts/"
done
chmod +x "${E2E}/test/scripts/"*.sh

# Union FHS test layout (full-stack e2e)
SB="${E2E}/test/standalone"
mkdir -p "${SB}/opt/cofiswarm" "${SB}/etc/cofiswarm/config/agents" \
  "${SB}/var/lib/cofiswarm/dispatch/sessions" "${SB}/var/lib/cofiswarm/dispatch/history" \
  "${SB}/var/lib/cofiswarm/slot-manager" "${SB}/var/lib/cofiswarm/kvpool" \
  "${SB}/var/lib/cofiswarm/models/llama" "${SB}/var/lib/cofiswarm/models/mlx" \
  "${SB}/var/log/cofiswarm/agent_logs" "${SB}/run/cofiswarm"
cp "$SWARM" "${SB}/etc/cofiswarm/config/swarm-config.json"
[[ -f "${FHS}/etc/cofiswarm/config/coordinator.json" ]] && \
  cp "${FHS}/etc/cofiswarm/config/coordinator.json" "${SB}/etc/cofiswarm/config/" || \
  cp "${MONO}/config/coordinator.json" "${SB}/etc/cofiswarm/config/" 2>/dev/null || true

cp "${MONO}/docs/sprints/SCALE-GATES.md" "${E2E}/test/gates/"
cp "${MONO}/docs/sprints/SCALE-0.md" "${E2E}/test/gates/" 2>/dev/null || true
cp "${MONO}/src/chaos.test.js" "${E2E}/test/ui-chaos/"
cp "${MONO}/yyyyy/tests/cpp/"* "${E2E}/test/cpp-legacy/" 2>/dev/null || true

cat > "${E2E}/test/scripts/run-stack-smoke.sh" <<'SH'
#!/usr/bin/env bash
# Probe migrated control-plane health endpoints (best-effort).
set -euo pipefail
declare -a TARGETS=(
  "dispatch:8010"
  "agent-registry:8012"
  "slot-manager:8013"
  "kvpool:8014"
  "mode-flat:8021"
  "mode-pipeline:8022"
  "mode-cascade:8023"
  "mode-router:8024"
  "convert:8015"
  "observer:8016"
  "zmq-bridge:5555"
  "rag:8001"
  "orchestrate:3003"
)
ok=0
skip=0
for t in "${TARGETS[@]}"; do
  name="${t%%:*}"
  port="${t##*:}"
  if curl -sf --max-time 2 "http://127.0.0.1:${port}/healthz" >/dev/null 2>&1; then
    echo "ok: ${name} :${port}"
    ok=$((ok + 1))
  elif curl -sf --max-time 2 "http://127.0.0.1:${port}/health" >/dev/null 2>&1; then
    echo "ok: ${name} :${port} (/health)"
    ok=$((ok + 1))
  else
    echo "skip: ${name} :${port} (not running)"
    skip=$((skip + 1))
  fi
done
echo "smoke: ${ok} up, ${skip} skipped"
[[ "${COFISWARM_E2E_LIVE:-0}" == "1" ]] && [[ "$ok" -ge 3 ]] || [[ "${COFISWARM_E2E_LIVE:-0}" != "1" ]]
SH
chmod +x "${E2E}/test/scripts/run-stack-smoke.sh"

cat > "${E2E}/test/scripts/test-e2e-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[[ -f "${ROOT}/test/gates/SCALE-GATES.md" ]] || exit 1
[[ -f "${ROOT}/test/ui-chaos/chaos.test.js" ]] || exit 1
n=$(find "${ROOT}/test/cpp-legacy" -name '*.cpp' | wc -l | tr -d ' ')
[[ "$n" -ge 10 ]] || { echo "expected cpp-legacy tests, got $n"; exit 1; }
for s in "${ROOT}/test/scripts/"*.sh; do bash -n "$s"; done
"${ROOT}/test/scripts/run-stack-smoke.sh"
echo "ok: e2e gate"
SH
chmod +x "${E2E}/test/scripts/test-e2e-gate.sh"

cat > "${E2E}/Makefile" <<'MK'
ROLE := e2e
.PHONY: test test-standalone-layout test-e2e-gate smoke
test: test-standalone-layout test-e2e-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh
test-e2e-gate:
	./test/scripts/test-e2e-gate.sh
smoke:
	COFISWARM_E2E_LIVE=1 ./test/scripts/run-stack-smoke.sh
MK

cat > "${E2E}/README.md" <<'MD'
# cofiswarm-e2e

Cross-repo gates, SCALE sprint checklists, UI chaos tests, and C++ legacy test corpus.

```bash
make test              # layout + artifact gate
make smoke             # live health probes (COFISWARM_E2E_LIVE=1)
```

Artifacts: `test/gates/SCALE-GATES.md`, `test/ui-chaos/`, `test/cpp-legacy/`.
MD

# --- models ---
MDL="${REPOS}/cofiswarm-models"
log "Sprint 12: cofiswarm-models"
mkdir -p "${MDL}/scripts/download" "${MDL}/catalog"

cp "${MONO}/scripts/curl-model-download-36GB.sh" "${MDL}/scripts/download/"
cp "${MONO}/scripts/cleanup-models.sh" "${MDL}/scripts/"
chmod +x "${MDL}/scripts/download/"*.sh "${MDL}/scripts/"*.sh 2>/dev/null || true
cp "${MONO}/docs/model-management.md" "${MDL}/catalog/README.md"

python3 - "$SWARM" "${MDL}/catalog/manifest.json" <<'PY'
import json, sys, collections
swarm = json.load(open(sys.argv[1]))
groups = collections.OrderedDict()
for a in swarm.get("agents", []):
    sg = a.get("server_group", "default")
    if sg not in groups:
        groups[sg] = {
            "server_group": sg,
            "engine": a.get("engine", "llama"),
            "port": a.get("port"),
            "model": a.get("model"),
            "agents": [],
        }
    groups[sg]["agents"].append(a["name"])
out = {
    "model_dir_env": "MATRIX_MODEL_DIR",
    "default_model_dir_darwin": "/Users/Shared/llama/models",
    "fhs_llama": "/var/lib/cofiswarm/models/llama",
    "fhs_mlx": "/var/lib/cofiswarm/models/mlx",
    "server_groups": list(groups.values()),
}
json.dump(out, open(sys.argv[2], "w"), indent=2)
print("server_groups", len(groups))
PY

cat > "${MDL}/test/scripts/test-models-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[[ -f "${ROOT}/catalog/README.md" ]] || exit 1
[[ -f "${ROOT}/catalog/manifest.json" ]] || exit 1
python3 - "${ROOT}/catalog/manifest.json" <<'PY'
import json, sys
m = json.load(open(sys.argv[1]))
assert m.get("server_groups"), "server_groups missing"
assert len(m["server_groups"]) >= 1
print("ok: manifest", len(m["server_groups"]), "server_groups")
PY
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
for link in llama mlx; do
  p="${FHS}/var/lib/cofiswarm/models/${link}"
  if [[ -e "$p" ]]; then
    echo "ok: FHS models/${link} -> $(readlink "$p" 2>/dev/null || echo present)"
  else
    echo "warn: missing ${p} (symlink in sprint 5)"
  fi
done
echo "ok: models gate"
SH
chmod +x "${MDL}/test/scripts/test-models-gate.sh"

cat > "${MDL}/Makefile" <<'MK'
ROLE := models
.PHONY: test test-standalone-layout test-models-gate
test: test-standalone-layout test-models-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh $(ROLE)
test-models-gate:
	./test/scripts/test-models-gate.sh
MK

cat > "${MDL}/README.md" <<'MD'
# cofiswarm-models

Model catalog manifest, download scripts, and FHS symlink contract.

| Path | Purpose |
|------|---------|
| `catalog/manifest.json` | server_group → model paths from swarm-config |
| `catalog/README.md` | model management guide |
| `scripts/download/` | `curl-model-download-36GB.sh` |
| `/var/lib/cofiswarm/models/{llama,mlx}` | host symlinks (Sprint 5) |
MD

# run gates
(cd "${E2E}" && make test)
(cd "${MDL}" && make test)

log "Sprint 12 done"
