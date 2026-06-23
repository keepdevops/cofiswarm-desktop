#!/usr/bin/env bash
# Sprint 9: mode-sdk + mode-flat/pipeline/cascade/router
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
CPP="${MONO}/yyyyy/cpp_core/src"
MODES="${CPP}/modes"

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

write_mode_gate() {
  local role="$1"
  cat > "${REPOS}/cofiswarm-${role}/test/scripts/test-mode-config-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROLE="${1:?usage: test-mode-config-gate.sh <role>}"
YAML="$(cd "$(dirname "$0")/../standalone/etc/cofiswarm/${ROLE}" && pwd)/${ROLE}.yaml"
[[ -f "$YAML" ]] || { echo "missing $YAML"; exit 1; }
grep -qE 'dispatch_url:' "$YAML" || { echo "missing dispatch_url in $YAML"; exit 1; }
grep -qE 'slot_manager_url:' "$YAML" || { echo "missing slot_manager_url in $YAML"; exit 1; }
echo "ok: ${ROLE} config points at dispatch + slot-manager"
SH
  chmod +x "${REPOS}/cofiswarm-${role}/test/scripts/test-mode-config-gate.sh"
}

write_mode_yaml() {
  local role="$1" port="$2" desc="$3"
  local dir="${REPOS}/cofiswarm-${role}/test/standalone/etc/cofiswarm/${role}"
  mkdir -p "$dir"
  cat > "${dir}/${role}.yaml" <<YAML
# ${desc}
mode: ${role}
listen: ":${port}"
dispatch_url: http://127.0.0.1:8010
slot_manager_url: http://127.0.0.1:8013
kvpool_url: http://127.0.0.1:8014
agent_registry_url: http://127.0.0.1:8012
YAML
  install -d "${FHS}/etc/cofiswarm/${role}"
  cp "${dir}/${role}.yaml" "${FHS}/etc/cofiswarm/${role}/"
}

write_mode_go_service() {
  local role="$1"
  local port="$2"
  local binary="cofiswarm-${role}"
  local repo="${REPOS}/${binary}"
  mkdir -p "${repo}/cmd/${binary}" "${repo}/configs"

  cat > "${repo}/go.mod" <<MOD
module github.com/keepdevops/${binary}

go 1.22

require github.com/keepdevops/cofiswarm-mode-sdk v0.0.0

replace github.com/keepdevops/cofiswarm-mode-sdk => ../cofiswarm-mode-sdk
MOD

  cat > "${repo}/cmd/${binary}/main.go" <<GO
package main

import (
	"flag"
	"log"
	"net/http"
	"os"

	"github.com/keepdevops/cofiswarm-mode-sdk/pkg/mode"
)

func main() {
	listen := flag.String("listen", "", "listen address override")
	cfg := flag.String("config", "", "mode yaml path")
	flag.Parse()
	if *cfg == "" {
		if v := os.Getenv("COFISWARM_MODE_CONFIG"); v != "" {
			*cfg = v
		} else {
			*cfg = "/etc/cofiswarm/${role}/${role}.yaml"
		}
	}
	srv, err := mode.NewServer("${role}", *cfg)
	if err != nil {
		log.Fatal(err)
	}
	addr := srv.Addr()
	if *listen != "" {
		addr = *listen
	}
	log.Printf("${role} listening on %s", addr)
	log.Fatal(http.ListenAndServe(addr, srv.Handler()))
}
GO

  cat > "${repo}/configs/${role}.yaml.example" <<YAML
mode: ${role}
listen: ":${port}"
dispatch_url: http://127.0.0.1:8010
slot_manager_url: http://127.0.0.1:8013
kvpool_url: http://127.0.0.1:8014
agent_registry_url: http://127.0.0.1:8012
YAML

  cat > "${repo}/Makefile" <<MK
ROLE := ${role}
.PHONY: build test test-standalone-layout test-mode-config-gate
build:
	go build -o bin/${binary} ./cmd/${binary}
test: build test-standalone-layout test-mode-config-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh \$(ROLE)
test-mode-config-gate:
	./test/scripts/test-mode-config-gate.sh \$(ROLE)
MK

  if [[ -f "${repo}/.gitignore" ]] && ! grep -q '^bin/' "${repo}/.gitignore"; then
    echo "bin/" >> "${repo}/.gitignore"
  fi

  write_mode_gate "${role}"
  write_mode_yaml "${role}" "${port}" "${role} mode plugin"
}

# --- mode-sdk ---
SDK="${REPOS}/cofiswarm-mode-sdk"
log "Sprint 9: cofiswarm-mode-sdk"
mkdir -p "${SDK}/include/cofiswarm" "${SDK}/src" "${SDK}/pkg/mode" "${SDK}/legacy/cpp" "${SDK}/docs"

cp "${MODES}/mode.h" "${SDK}/include/cofiswarm/mode.h"
cp "${CPP}/mode_module.h" "${SDK}/include/cofiswarm/mode_module.h"
cp "${CPP}/mode_module.cpp" "${SDK}/src/"
cp "${CPP}/mode_module_policy.h" "${SDK}/include/cofiswarm/" 2>/dev/null || true
cp "${MODES}/registry.cpp" "${SDK}/src/registry.cpp"
cp "${MODES}/README.md" "${SDK}/docs/MODES-LEGACY.md" 2>/dev/null || cp "${MODES}/README.md" "${SDK}/docs/MODES-LEGACY.md"

cat > "${SDK}/go.mod" <<'MOD'
module github.com/keepdevops/cofiswarm-mode-sdk

go 1.22

require gopkg.in/yaml.v3 v3.0.1
MOD

cat > "${SDK}/pkg/mode/config.go" <<'GO'
package mode

import (
	"fmt"
	"os"

	"gopkg.in/yaml.v3"
)

type Config struct {
	Mode             string `yaml:"mode"`
	Listen           string `yaml:"listen"`
	DispatchURL      string `yaml:"dispatch_url"`
	SlotManagerURL   string `yaml:"slot_manager_url"`
	KVPoolURL        string `yaml:"kvpool_url"`
	AgentRegistryURL string `yaml:"agent_registry_url"`
}

func LoadConfig(path string) (Config, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return Config{}, err
	}
	var cfg Config
	if err := yaml.Unmarshal(b, &cfg); err != nil {
		return Config{}, err
	}
	if cfg.DispatchURL == "" || cfg.SlotManagerURL == "" {
		return Config{}, fmt.Errorf("dispatch_url and slot_manager_url required in %s", path)
	}
	return cfg, nil
}
GO

cat > "${SDK}/pkg/mode/envelope.go" <<'GO'
package mode

type Envelope struct {
	Mode   string                 `json:"mode"`
	Agents map[string]string      `json:"agents"`
	Final  *string                `json:"final"`
	Meta   map[string]interface{} `json:"meta"`
}

func StubEnvelope(modeName, prompt string) Envelope {
	final := prompt
	return Envelope{
		Mode:   modeName,
		Agents: map[string]string{"architect": prompt},
		Final:  &final,
		Meta:   map[string]interface{}{"stub": true},
	}
}
GO

cat > "${SDK}/pkg/mode/server.go" <<'GO'
package mode

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

type Server struct {
	name string
	cfg  Config
}

func NewServer(name, configPath string) (*Server, error) {
	cfg, err := LoadConfig(configPath)
	if err != nil {
		return nil, err
	}
	if cfg.Mode == "" {
		cfg.Mode = name
	}
	if cfg.Listen == "" {
		cfg.Listen = ":8020"
	}
	return &Server{name: name, cfg: cfg}, nil
}

func (s *Server) Addr() string { return s.cfg.Listen }

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/v1/info", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"mode": s.cfg.Mode, "dispatch_url": s.cfg.DispatchURL,
			"slot_manager_url": s.cfg.SlotManagerURL,
		})
	})
	mux.HandleFunc("/v1/execute", s.handleExecute)
	return mux
}

type executeRequest struct {
	Prompt     string                 `json:"prompt"`
	ModeConfig map[string]interface{} `json:"mode_config"`
}

func (s *Server) handleExecute(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	body, _ := io.ReadAll(r.Body)
	var req executeRequest
	if err := json.Unmarshal(body, &req); err != nil || strings.TrimSpace(req.Prompt) == "" {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "empty prompt"})
		return
	}
	// Bridge: verify slot-manager reachable (best-effort)
	client := &http.Client{}
	if resp, err := client.Get(s.cfg.SlotManagerURL + "/healthz"); err == nil {
		resp.Body.Close()
	}
	env := StubEnvelope(s.cfg.Mode, req.Prompt)
	env.Meta["dispatch_url"] = s.cfg.DispatchURL
	_ = json.NewEncoder(w).Encode(env)
}
GO

cat > "${SDK}/Makefile" <<'MK'
.PHONY: test test-standalone-layout
test: test-standalone-layout
test-standalone-layout:
	./test/scripts/assert-layout.sh mode-sdk
MK

cat > "${SDK}/README.md" <<'MD'
# cofiswarm-mode-sdk

Shared mode plugin contract (C++ reference + Go HTTP helpers).

- C++: `include/cofiswarm/mode.h`, `src/registry.cpp` (coordinator legacy)
- Go: `pkg/mode` — config YAML, envelope, HTTP server scaffold for mode repos

## Go usage

```go
srv, _ := mode.NewServer("flat", "/etc/cofiswarm/mode-flat/mode-flat.yaml")
http.ListenAndServe(srv.Addr(), srv.Handler())
```

Config must include `dispatch_url` and `slot_manager_url`.
MD

# --- four mode repos ---
log "Sprint 9: mode-flat"
FLAT="${REPOS}/cofiswarm-mode-flat"
mkdir -p "${FLAT}/legacy/cpp"
cp "${MODES}/flat.cpp" "${FLAT}/legacy/cpp/"
write_mode_go_service "mode-flat" 8021

log "Sprint 9: mode-pipeline"
PIPE="${REPOS}/cofiswarm-mode-pipeline"
mkdir -p "${PIPE}/legacy/cpp"
for f in pipeline.cpp pipeline_exec.h pipeline_order.cpp pipeline_order.h \
         pipeline_prompts.cpp pipeline_prompts.h pipeline_stage_loop.h pipeline_stage_run.h; do
  [[ -f "${MODES}/${f}" ]] && cp "${MODES}/${f}" "${PIPE}/legacy/cpp/" || true
done
cp "${CPP}/coordinator_routes_architect_stream_pipeline.cpp" "${PIPE}/legacy/cpp/stream_bridge.cpp" 2>/dev/null || true
write_mode_go_service "mode-pipeline" 8022

log "Sprint 9: mode-cascade"
CASC="${REPOS}/cofiswarm-mode-cascade"
mkdir -p "${CASC}/legacy/cpp"
for f in cascade.cpp cascade_exec.h cascade_exec_synth.h; do
  cp "${MODES}/${f}" "${CASC}/legacy/cpp/"
done
cp "${CPP}/coordinator_routes_architect_stream_modes.cpp" "${CASC}/legacy/cpp/stream_bridge.cpp" 2>/dev/null || true
write_mode_go_service "mode-cascade" 8023

log "Sprint 9: mode-router"
ROUT="${REPOS}/cofiswarm-mode-router"
mkdir -p "${ROUT}/legacy/cpp"
for f in router.cpp router_classifier.cpp router_classifier.h router_dispatch.cpp \
         router_dispatch.h router_dispatch_collect.h router_endpoint.cpp router_endpoint.h \
         router_plan_parse.cpp router_plan_parse.h router_plan_parse_impl.h \
         router_selected_parse.cpp router_selected_parse.h router_setup.h; do
  [[ -f "${MODES}/${f}" ]] && cp "${MODES}/${f}" "${ROUT}/legacy/cpp/" || true
done
cp "${CPP}/coordinator_routes_architect_stream_router.cpp" "${ROUT}/legacy/cpp/stream_bridge.cpp" 2>/dev/null || true
write_mode_go_service "mode-router" 8024

for role in mode-flat mode-pipeline mode-cascade mode-router; do
  port=$(grep listen "${REPOS}/cofiswarm-${role}/test/standalone/etc/cofiswarm/${role}/${role}.yaml" | awk '{print $2}' | tr -d '"')
  cat > "${REPOS}/cofiswarm-${role}/README.md" <<MD
# cofiswarm-${role}

Mode plugin service (${role#mode-}) — HTTP execute endpoint for \`cofiswarm-dispatch\`.

- SDK: [cofiswarm-mode-sdk](../cofiswarm-mode-sdk)
- Legacy C++: \`legacy/cpp/\`
- Config gate: \`dispatch_url\` + \`slot_manager_url\` in \`test/standalone/etc/cofiswarm/${role}/${role}.yaml\`

## Run

\`\`\`bash
make build
./bin/cofiswarm-${role} -config test/standalone/etc/cofiswarm/${role}/${role}.yaml
\`\`\`

Default listen: \`${port}\`
MD
done

if go_build; then
  (cd "${SDK}" && go mod tidy)
  for role in mode-flat mode-pipeline mode-cascade mode-router; do
    (cd "${REPOS}/cofiswarm-${role}" && go mod tidy && go build -o "bin/cofiswarm-${role}" "./cmd/cofiswarm-${role}")
    "${REPOS}/cofiswarm-${role}/test/scripts/test-mode-config-gate.sh" "${role}"
  done
  log "mode services built"
else
  log "warn: go not found — skip build"
fi

log "Sprint 9 done"
