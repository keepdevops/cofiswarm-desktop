#!/usr/bin/env bash
# Sprint 10: orchestrate + rag + rag-worker
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
CPP="${MONO}/yyyyy/cpp_core/src"
ORCH="${MONO}/orchestration"
COORD="${FHS}/etc/cofiswarm/config/coordinator.json"
[[ -f "$COORD" ]] || COORD="${MONO}/config/coordinator.json"

log() { printf '==> %s\n' "$*"; }

fix_imports() {
  local dir="$1" pkg="$2"
  find "$dir" -name '*.py' -print0 | while IFS= read -r -d '' f; do
    sed -i '' \
      -e "s/from orchestration\\.rag/from cofiswarm_rag/g" \
      -e "s/from orchestration\\./from ${pkg}./g" \
      -e "s/import orchestration\\.rag/import cofiswarm_rag/g" \
      -e "s/import orchestration\\./import ${pkg}./g" \
      "$f"
  done
}

write_rag_config_gate() {
  local repo="$1"
  cat > "${repo}/test/scripts/test-rag-config-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CFG="${ROOT}/test/standalone/etc/cofiswarm/config/coordinator.json"
export PYTHONPATH="${ROOT}/src:${PYTHONPATH:-}"
python3 - "$CFG" <<'PY'
import sys
from cofiswarm_rag.config import load_rag_config
rag = load_rag_config(sys.argv[1])
assert rag.get("enabled") is True, rag
assert rag.get("embedder") in ("hash", "mlx"), rag
assert "top_k" in rag, rag
print("ok: rag config from coordinator.json:", rag)
PY
SH
  chmod +x "${repo}/test/scripts/test-rag-config-gate.sh"
}

# --- orchestrate ---
OR="${REPOS}/cofiswarm-orchestrate"
log "Sprint 10: cofiswarm-orchestrate"
mkdir -p "${OR}/src/cofiswarm_orchestrate/mlx_coordinator" \
         "${OR}/src/cofiswarm_orchestrate/lifecycle" \
         "${OR}/src/cofiswarm_orchestrate/telemetry" \
         "${OR}/spec" "${OR}/scripts"

cp "${ORCH}/manager.py" "${OR}/src/cofiswarm_orchestrate/"
cp "${ORCH}/memory_utils.py" "${OR}/src/cofiswarm_orchestrate/" 2>/dev/null || true
cp "${ORCH}/mlx_coordinator/"*.py "${OR}/src/cofiswarm_orchestrate/mlx_coordinator/"
cp "${ORCH}/lifecycle/check.py" "${OR}/src/cofiswarm_orchestrate/lifecycle/"
cp "${ORCH}/lifecycle/_proc.py" "${OR}/src/cofiswarm_orchestrate/lifecycle/"
cp "${ORCH}/telemetry/"*.py "${OR}/src/cofiswarm_orchestrate/telemetry/"
cp "${ORCH}/requirements.txt" "${OR}/requirements.txt"
touch "${OR}/src/cofiswarm_orchestrate/__init__.py"
touch "${OR}/src/cofiswarm_orchestrate/mlx_coordinator/__init__.py"
touch "${OR}/src/cofiswarm_orchestrate/lifecycle/__init__.py"
touch "${OR}/src/cofiswarm_orchestrate/telemetry/__init__.py"

fix_imports "${OR}/src/cofiswarm_orchestrate" "cofiswarm_orchestrate"

# manager REPO_ROOT fix — point at env not monorepo
python3 - <<'PY' "${OR}/src/cofiswarm_orchestrate/manager.py"
import pathlib, sys
p = pathlib.Path(sys.argv[1])
text = p.read_text()
text = text.replace(
    'REPO_ROOT = Path(__file__).resolve().parent.parent',
    'REPO_ROOT = Path(os.environ.get("COFISWARM_CONFIG_ROOT", "/etc/cofiswarm/config")).parent',
)
if 'import os' not in text.split('\n')[0:15]:
    text = text.replace('from pathlib import Path', 'import os\nfrom pathlib import Path', 1)
p.write_text(text)
PY

cp "${CPP}/proxy_routes_orchestrate.cpp" "${OR}/spec/" 2>/dev/null || true
cp "${CPP}/proxy_routes_orchestrate.h" "${OR}/spec/" 2>/dev/null || true
cat > "${OR}/spec/proxy-routes.md" <<'MD'
# Proxy orchestrate routes (legacy)

Extracted from `proxy_routes_orchestrate.cpp`. Sidecar serves `/api/orchestrate*` on `:3003`.
MD

cat > "${OR}/scripts/run-sidecar.py" <<'PY'
#!/usr/bin/env python3
import os, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
os.environ.setdefault("ORCH_SIDECAR_PORT", "3003")
from cofiswarm_orchestrate.mlx_coordinator.sidecar import main
if __name__ == "__main__":
    main()
PY
chmod +x "${OR}/scripts/run-sidecar.py"

cat > "${OR}/Makefile" <<'MK'
ROLE := orchestrate
.PHONY: test test-standalone-layout test-import
test: test-standalone-layout test-import
test-standalone-layout:
	./test/scripts/assert-layout.sh $(ROLE)
test-import:
	PYTHONPATH=src python3 -c "from cofiswarm_orchestrate import manager; print('ok:', manager.__name__)"
MK

cat > "${OR}/README.md" <<'MD'
# cofiswarm-orchestrate

Python sidecar for orchestrate modes (`map_reduce`, `speculative`, etc.) on `:3003`.

- Source: monorepo `orchestration/` (manager, mlx_coordinator, lifecycle/check, telemetry)
- Run: `PYTHONPATH=src python3 scripts/run-sidecar.py`
MD

# --- rag ---
RAG="${REPOS}/cofiswarm-rag"
log "Sprint 10: cofiswarm-rag"
mkdir -p "${RAG}/src/cofiswarm_rag" "${RAG}/migrations" "${RAG}/scripts" "${RAG}/spec"
mkdir -p "${RAG}/test/standalone/etc/cofiswarm/config"

cp "${ORCH}/rag/"*.py "${RAG}/src/cofiswarm_rag/"
cp "${ORCH}/rag/migrations/"* "${RAG}/migrations/"
cp "${MONO}/scripts/rag-ingest-server.py" "${RAG}/scripts/ingest-server.py"
cp "${CPP}/coordinator_routes_rag_health.cpp" "${RAG}/spec/health.cpp.reference" 2>/dev/null || true

cat > "${RAG}/spec/health.md" <<'MD'
# RAG health contract

`GET /health` → `{ok, embedder}` — mirrors coordinator `GET /api/rag/health` embedder/top_k fields from coordinator.json rag block.
MD

cat > "${RAG}/src/cofiswarm_rag/config.py" <<'PY'
"""Load rag block from FHS coordinator.json (Sprint 10 gate)."""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

VALID_EMBEDDERS = frozenset({"hash", "mlx"})


def coordinator_config_path() -> Path:
    env = os.environ.get("COFISWARM_COORDINATOR_CONFIG")
    if env:
        return Path(env)
    etc = os.environ.get("COFISWARM_ETC", "/etc/cofiswarm")
    return Path(etc) / "config" / "coordinator.json"


def load_rag_config(path: str | Path | None = None) -> dict[str, Any]:
    cfg_path = Path(path) if path else coordinator_config_path()
    if not cfg_path.is_file():
        raise FileNotFoundError(f"coordinator config not found: {cfg_path}")
    doc = json.loads(cfg_path.read_text())
    rag = doc.get("rag")
    if not isinstance(rag, dict):
        raise ValueError(f"coordinator.json missing rag block: {cfg_path}")
    return rag


def rag_embedder(path: str | Path | None = None) -> str:
    env = os.environ.get("RAG_INGEST_EMBEDDER")
    if env in VALID_EMBEDDERS:
        return env
    emb = load_rag_config(path).get("embedder")
    if emb in VALID_EMBEDDERS:
        return str(emb)
    return "hash"
PY

mkdir -p "${RAG}/src/cofiswarm_rag/telemetry"
touch "${RAG}/src/cofiswarm_rag/telemetry/__init__.py"
cat > "${RAG}/src/cofiswarm_rag/telemetry/metrics.py" <<'PY'
"""Lightweight metrics stubs — full prometheus in cofiswarm-orchestrate."""
from __future__ import annotations

class _NoopMetric:
    def labels(self, **_kwargs) -> "_NoopMetric":
        return self
    def observe(self, *_a, **_k) -> None:
        return None
    def inc(self, *_a, **_k) -> None:
        return None

RAG_CHUNKS_RETURNED = _NoopMetric()
RAG_QUERY_SECONDS = _NoopMetric()
RAG_EMBED_SECONDS = _NoopMetric()
RAG_DB_ERRORS = _NoopMetric()
PY

fix_imports "${RAG}/src/cofiswarm_rag" "cofiswarm_rag"
# service still references service_jobs in same package
sed -i '' 's/from cofiswarm_rag\.service_jobs/from cofiswarm_rag.service_jobs/g' "${RAG}/src/cofiswarm_rag/service.py" 2>/dev/null || true

python3 - <<'PY' "${RAG}/src/cofiswarm_rag/service.py"
import pathlib, sys
p = pathlib.Path(sys.argv[1])
text = p.read_text()
if "cofiswarm_rag.config" not in text:
    text = text.replace(
        'from cofiswarm_rag.service_jobs import JobRegistry',
        'from cofiswarm_rag.config import rag_embedder\nfrom cofiswarm_rag.service_jobs import JobRegistry',
        1,
    )
    text = text.replace(
        'def make_app(embedder_name: str = "hash") -> web.Application:',
        'def make_app(embedder_name: str | None = None) -> web.Application:\n    if embedder_name is None:\n        try:\n            embedder_name = rag_embedder()\n        except Exception:\n            embedder_name = "hash"',
        1,
    )
p.write_text(text)
PY

cat > "${RAG}/scripts/ingest-server.py" <<'PY'
#!/usr/bin/env python3
import sys
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
from cofiswarm_rag.service import main
if __name__ == "__main__":
    main()
PY
chmod +x "${RAG}/scripts/ingest-server.py"

cp "$COORD" "${RAG}/test/standalone/etc/cofiswarm/config/coordinator.json"
install -d "${FHS}/etc/cofiswarm/config"
cp "$COORD" "${FHS}/etc/cofiswarm/config/coordinator.json" 2>/dev/null || true
install -d "${FHS}/var/lib/cofiswarm/rag/index"

write_rag_config_gate "${RAG}"

cat > "${RAG}/Makefile" <<'MK'
ROLE := rag
.PHONY: test test-standalone-layout test-rag-config-gate
test: test-standalone-layout test-rag-config-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh $(ROLE)
test-rag-config-gate:
	./test/scripts/test-rag-config-gate.sh
MK

cat > "${RAG}/README.md" <<'MD'
# cofiswarm-rag

RAG ingest + retrieve sidecar (`:8001`). Reads `rag` block from `/etc/cofiswarm/config/coordinator.json`.

```bash
COFISWARM_COORDINATOR_CONFIG=test/standalone/etc/cofiswarm/config/coordinator.json \
  PYTHONPATH=src python3 scripts/ingest-server.py --embedder hash
```
MD

# --- rag-worker ---
RW="${REPOS}/cofiswarm-rag-worker"
log "Sprint 10: cofiswarm-rag-worker"
mkdir -p "${RW}/src/cofiswarm_rag_worker" "${RW}/scripts"

cp "${ORCH}/rag/service_jobs.py" "${RW}/src/cofiswarm_rag_worker/jobs.py"

cat > "${RW}/src/cofiswarm_rag_worker/auto_index.py" <<'PY'
"""Background index queue — no posix_spawn (Sprint 10). Enqueue paths for rag-worker."""
from __future__ import annotations

import json
import logging
import os
from pathlib import Path

logger = logging.getLogger(__name__)


def index_root() -> Path:
    lib = os.environ.get("COFISWARM_VAR_LIB", "/var/lib/cofiswarm")
    return Path(lib) / "rag" / "index"


def enqueue(path: Path, *, state_dir: Path | None = None) -> Path:
    state_dir = state_dir or (index_root() / "queue")
    state_dir.mkdir(parents=True, exist_ok=True)
    job_file = state_dir / f"{path.name}.json"
    job_file.write_text(json.dumps({"path": str(path), "status": "queued"}))
    logger.info("queued auto-index job %s", job_file)
    return job_file
PY

touch "${RW}/src/cofiswarm_rag_worker/__init__.py"

cp "${MONO}/scripts/rag-docker-compose.sh" "${RW}/scripts/rag-docker-compose.sh"
sed -i '' "s|docker/pgvector/docker-compose.yml|cofiswarm-launcher/compose/docker-compose.yml|g" \
  "${RW}/scripts/rag-docker-compose.sh" 2>/dev/null || true
python3 - <<'PY' "${RW}/scripts/rag-docker-compose.sh"
import pathlib, sys
p = pathlib.Path(sys.argv[1])
text = p.read_text()
launcher = pathlib.Path.home() / "cofiswarm/repos/cofiswarm-launcher/compose/docker-compose.yml"
text = text.replace(
    'COMPOSE_FILE="$ROOT/docker/pgvector/docker-compose.yml"',
    f'COMPOSE_FILE="${{COFISWARM_LAUNCHER_COMPOSE:-{launcher}}}"',
)
p.write_text(text)
PY
chmod +x "${RW}/scripts/rag-docker-compose.sh"

cat > "${RW}/Makefile" <<'MK'
ROLE := rag-worker
.PHONY: test test-standalone-layout
test: test-standalone-layout
test-standalone-layout:
	./test/scripts/assert-layout.sh $(ROLE)
MK

cat > "${RW}/README.md" <<'MD'
# cofiswarm-rag-worker

RAG background jobs (`jobs.py`) and auto-index queue (`auto_index.py` — no spawn).

- `scripts/rag-docker-compose.sh` → cofiswarm-launcher compose pgvector
- Index state: `/var/lib/cofiswarm/rag/index`
MD

install -d "${FHS}/var/lib/cofiswarm/rag/index"

# run gates
"${RAG}/test/scripts/test-rag-config-gate.sh" || {
  # fix gate script python path
  export PYTHONPATH="${RAG}/src"
  python3 -c "from cofiswarm_rag.config import load_rag_config; print(load_rag_config('${RAG}/test/standalone/etc/cofiswarm/config/coordinator.json'))"
}

cd "${OR}" && make test
cd "${RAG}" && make test
cd "${RW}" && make test

log "Sprint 10 done"
