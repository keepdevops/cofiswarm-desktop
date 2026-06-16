#!/usr/bin/env bash
# Sprint 15 (post-cutover): infer-vllm, adapters, tools — deferred from MIGRATION-SPRINTS
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
CPP="${MONO}/yyyyy/cpp_core/src"
DEPLOY="${REPOS}/cofiswarm-deploy"

log() { printf '==> %s\n' "$*"; }

go_build() {
  export CGO_ENABLED=0
  if command -v go >/dev/null 2>&1; then return 0; fi
  if [[ -x "${HOME}/.local/go/bin/go" ]]; then
    export PATH="${HOME}/.local/go/bin:${PATH}"
    return 0
  fi
  return 1
}

write_adapter_gate() {
  local role="$1"
  cat > "${REPOS}/cofiswarm-${role}/test/scripts/test-adapter-config-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROLE="${1:?}"
YAML="$(cd "$(dirname "$0")/../standalone/etc/cofiswarm/${ROLE}" && pwd)/${ROLE}.yaml"
grep -qE 'dispatch_url:' "$YAML" && grep -qE 'slot_manager_url:' "$YAML"
echo "ok: ${ROLE} → dispatch + slot-manager"
SH
  chmod +x "${REPOS}/cofiswarm-${role}/test/scripts/test-adapter-config-gate.sh"
}

write_adapter_yaml() {
  local role="$1"
  local port="$2"
  local upstream="agentic"
  if [[ "$role" == *openai* ]]; then upstream="openai_compat"; fi
  local dir="${REPOS}/cofiswarm-${role}/test/standalone/etc/cofiswarm/${role}"
  mkdir -p "$dir"
  cat > "${dir}/${role}.yaml" <<YAML
adapter: ${role}
listen: ":${port}"
dispatch_url: http://127.0.0.1:8010
slot_manager_url: http://127.0.0.1:8013
upstream_type: ${upstream}
YAML
  install -d "${FHS}/etc/cofiswarm/${role}"
  cp "${dir}/${role}.yaml" "${FHS}/etc/cofiswarm/${role}/"
}

write_adapter_service() {
  local role="$1"
  local port="$2"
  local binary="cofiswarm-${role}"
  local repo="${REPOS}/${binary}"
  mkdir -p "${repo}/cmd/${binary}" "${repo}/internal/httpapi" "${repo}/spec"
  cat > "${repo}/go.mod" <<MOD
module github.com/keepdevops/${binary}

go 1.22

require gopkg.in/yaml.v3 v3.0.1
MOD
  cat > "${repo}/internal/httpapi/server.go" <<'GO'
package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"os"

	"gopkg.in/yaml.v3"
)

type Config struct {
	Adapter         string `yaml:"adapter"`
	Listen          string `yaml:"listen"`
	DispatchURL     string `yaml:"dispatch_url"`
	SlotManagerURL  string `yaml:"slot_manager_url"`
	UpstreamType    string `yaml:"upstream_type"`
}

func Load(path string) (Config, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return Config{}, err
	}
	var c Config
	return c, yaml.Unmarshal(b, &c)
}

type Server struct{ cfg Config }

func New(cfg Config) *Server { return &Server{cfg: cfg} }

func (s *Server) Addr() string { return s.cfg.Listen }

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/v1/info", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(s.cfg)
	})
	mux.HandleFunc("/v1/chat/completions", s.chatCompletions)
	return mux
}

func (s *Server) chatCompletions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	body, _ := io.ReadAll(r.Body)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"adapter": s.cfg.Adapter, "stub": true,
		"dispatch_url": s.cfg.DispatchURL,
		"note":         "forward to cofiswarm-dispatch in production",
		"bytes":        len(body),
	})
}
GO
  cat > "${repo}/cmd/${binary}/main.go" <<EOF
package main

import (
	"flag"
	"log"
	"net/http"
	"os"

	"github.com/keepdevops/${binary}/internal/httpapi"
)

func main() {
	cfgPath := flag.String("config", "", "adapter yaml")
	flag.Parse()
	if *cfgPath == "" {
		*cfgPath = "/etc/cofiswarm/${role}/${role}.yaml"
		if v := os.Getenv("COFISWARM_ADAPTER_CONFIG"); v != "" {
			*cfgPath = v
		}
	}
	cfg, err := httpapi.Load(*cfgPath)
	if err != nil {
		log.Fatal(err)
	}
	srv := httpapi.New(cfg)
	log.Printf("${role} on %s", srv.Addr())
	log.Fatal(http.ListenAndServe(srv.Addr(), srv.Handler()))
}
EOF
  write_adapter_yaml "${role}" "${port}"
  write_adapter_gate "${role}"
  cat > "${repo}/Makefile" <<MK
ROLE := ${role}
.PHONY: build test
build:
	go build -o bin/${binary} ./cmd/${binary}
test: build test-standalone-layout test-adapter-config-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh \$(ROLE)
test-adapter-config-gate:
	./test/scripts/test-adapter-config-gate.sh \$(ROLE)
MK
  echo "bin/" >> "${repo}/.gitignore" 2>/dev/null || true
}

# --- infer-vllm ---
VLLM="${REPOS}/cofiswarm-infer-vllm"
log "Sprint 15: cofiswarm-infer-vllm"
mkdir -p "${VLLM}/deploy" "${VLLM}/legacy/cpp" "${VLLM}/cmd/cofiswarm-infer-vllm" "${VLLM}/internal/httpapi"
cp "${DEPLOY}/compose/Dockerfile.vllm-metal" "${VLLM}/deploy/Dockerfile"
cp "${CPP}/proxy_validate_vllm.cpp" "${CPP}/proxy_validate_vllm.h" "${VLLM}/legacy/cpp/" 2>/dev/null || true
cat > "${VLLM}/configs/infer-vllm.env.example" <<'ENV'
COFISWARM_INFER_PORT=8088
COFISWARM_INFER_HOST=127.0.0.1
ENV
cat > "${VLLM}/go.mod" <<'MOD'
module github.com/keepdevops/cofiswarm-infer-vllm
go 1.22
MOD
cat > "${VLLM}/cmd/cofiswarm-infer-vllm/main.go" <<'GO'
package main

import (
	"flag"
	"log"
	"net/http"
)

func main() {
	addr := flag.String("listen", ":8088", "health/metadata port")
	flag.Parse()
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Write([]byte("ok"))
	})
	mux.HandleFunc("/v1/info", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"engine":"vllm","stub":true,"note":"run deploy/Dockerfile for full vllm-metal"}`))
	})
	log.Printf("infer-vllm metadata on %s", *addr)
	log.Fatal(http.ListenAndServe(*addr, mux))
}
GO
cat > "${VLLM}/Makefile" <<'MK'
ROLE := infer-vllm
.PHONY: build test
build:
	go build -o bin/cofiswarm-infer-vllm ./cmd/cofiswarm-infer-vllm
test: build test-standalone-layout
test-standalone-layout:
	./test/scripts/assert-layout.sh $(ROLE)
MK

# --- adapters ---
log "Sprint 15: cofiswarm-adapter-openai-compat"
write_adapter_service "adapter-openai-compat" 8031
cat > "${REPOS}/cofiswarm-adapter-openai-compat/spec/README.md" <<'MD'
# OpenAI-compatible adapter (Type 2 client surface)

`POST /v1/chat/completions` → `cofiswarm-dispatch` (stub in Sprint 15).
MD

log "Sprint 15: cofiswarm-adapter-agentic"
write_adapter_service "adapter-agentic" 8032
cat > "${REPOS}/cofiswarm-adapter-agentic/spec/README.md" <<'MD'
# Agentic adapter (Type 3 — OpenCode / Kimi harness)

Routes agentic tool loops to dispatch; config mirrors mode plugin YAML contract.
MD

# --- tools ---
TOOLS="${REPOS}/cofiswarm-tools"
log "Sprint 15: cofiswarm-tools"
mkdir -p "${TOOLS}/src/cofiswarm_tools/modes/_helpers" \
  "${TOOLS}/src/cofiswarm_tools/stubs/backends" \
  "${TOOLS}/src/cofiswarm_tools/stubs/orchestration"
cp "${MONO}/orchestration/modes/"*.py "${TOOLS}/src/cofiswarm_tools/modes/" 2>/dev/null || true
cp -R "${MONO}/orchestration/modes/_helpers/." "${TOOLS}/src/cofiswarm_tools/modes/_helpers/" 2>/dev/null || true
touch "${TOOLS}/src/cofiswarm_tools/__init__.py"
cat > "${TOOLS}/src/cofiswarm_tools/stubs/backends/base.py" <<'PY'
from __future__ import annotations
from dataclasses import dataclass
from typing import Any, Mapping, Optional

@dataclass
class GenerateRequest:
    prompt: str
    params: Optional[Mapping[str, Any]] = None

class InferenceBackend:
    async def generate(self, req: GenerateRequest): ...
PY
cat > "${TOOLS}/src/cofiswarm_tools/stubs/orchestration/manager.py" <<'PY'
from dataclasses import dataclass

@dataclass
class AgentConfig:
    id: str
    name: str = ""
PY
touch "${TOOLS}/src/cofiswarm_tools/stubs/backends/__init__.py" \
  "${TOOLS}/src/cofiswarm_tools/stubs/orchestration/__init__.py"
cat > "${TOOLS}/requirements.txt" <<'REQ'
aiohttp>=3.9
REQ
cat > "${TOOLS}/test/scripts/test-tools-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export PYTHONPATH="${ROOT}/src:${ROOT}/src/cofiswarm_tools/stubs:${PYTHONPATH:-}"
python3 -c "from cofiswarm_tools.modes.map_reduce import MapReduceMode; print('ok:', MapReduceMode.__name__)"
test -f "${ROOT}/src/cofiswarm_tools/modes/map_reduce.py"
echo "ok: tools modes import"
SH
chmod +x "${TOOLS}/test/scripts/test-tools-gate.sh"
cat > "${TOOLS}/Makefile" <<'MK'
ROLE := tools
.PHONY: test
test: test-standalone-layout test-tools-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh $(ROLE)
test-tools-gate:
	./test/scripts/test-tools-gate.sh
MK

# --- docs ---
cat > "${MONO}/docs/POST-MIGRATION-SPRINT-15.md" <<'MD'
# Post-migration Sprint 15 — Phase 6 optional repos

| Repo | Port | Status |
|------|------|--------|
| cofiswarm-infer-vllm | 8088 | Dockerfile + health stub |
| cofiswarm-adapter-openai-compat | 8031 | OpenAI surface stub |
| cofiswarm-adapter-agentic | 8032 | Agentic harness stub |
| cofiswarm-tools | — | orchestrate modes (map_reduce, etc.) |

Still optional: infer-sglang, infer-ollama, backend-vllm, grafana dashboards.
MD
cp "${MONO}/docs/POST-MIGRATION-SPRINT-15.md" "${REPOS}/cofiswarm-docs/POST-MIGRATION-SPRINT-15.md" 2>/dev/null || true

if go_build; then
  (cd "${VLLM}" && go build -o bin/cofiswarm-infer-vllm ./cmd/cofiswarm-infer-vllm)
  for r in adapter-openai-compat adapter-agentic; do
    (cd "${REPOS}/cofiswarm-${r}" && go mod tidy && go build -o "bin/cofiswarm-${r}" "./cmd/cofiswarm-${r}")
  done
fi
(cd "${TOOLS}" && make test)
for r in infer-vllm adapter-openai-compat adapter-agentic; do
  (cd "${REPOS}/cofiswarm-${r}" && make test)
done

for repo in cofiswarm-infer-vllm cofiswarm-adapter-openai-compat cofiswarm-adapter-agentic cofiswarm-tools; do
  git -C "${REPOS}/${repo}" add -A
  git -C "${REPOS}/${repo}" commit -m "Sprint 15: phase-6 deferred repo scaffold (post-cutover)." 2>/dev/null || true
  git -C "${REPOS}/${repo}" push origin main 2>/dev/null || true
done
git -C "$MONO" add docs/POST-MIGRATION-SPRINT-15.md scripts/migrate-sprint-15.sh 2>/dev/null || true
git -C "$MONO" commit -m "Sprint 15: document phase-6 optional repos." 2>/dev/null || true
git -C "$MONO" push origin HEAD 2>/dev/null || true

log "Sprint 15 done"
