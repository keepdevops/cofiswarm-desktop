#!/usr/bin/env bash
# Sprint 7: agent-registry + launcher
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
CPP="${MONO}/yyyyy/cpp_core/src"
SWARM="${FHS}/etc/cofiswarm/config/swarm-config.json"
[[ -f "$SWARM" ]] || SWARM="${MONO}/swarm-config.json"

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

copy_registry_cpp() {
  local dest="$1/legacy/cpp"
  mkdir -p "$dest"
  for f in agent.h swarm_config_roster.cpp swarm_config_roster.h swarm_config_roster_io.h \
           coordinator_routes_agents_meta.cpp coordinator_routes_agents_desc.h \
           coordinator_routes_agent_tokens.cpp coordinator_routes_agent_tokens.h \
           coordinator_routes_modes.cpp coordinator_routes_modes_config.h \
           coordinator_routes_modes_put.cpp coordinator_routes_modes_put_impl.h \
           coordinator_routes_core.cpp; do
    [[ -f "${CPP}/${f}" ]] && cp "${CPP}/${f}" "${dest}/" || true
  done
  mkdir -p "$1/spec"
  cp "${MONO}/src/layouts/BrewConfigAgentsSection.js" "$1/spec/ui-fields.js.reference" 2>/dev/null || true
}

copy_launcher_cpp() {
  local dest="$1/legacy/cpp"
  mkdir -p "$dest"
  for f in proxy_configure.cpp proxy_configure.h proxy_configure_internal.h \
           proxy_configure_ports.h proxy_configure_ports_assign.h \
           proxy_configure_ports_build.cpp proxy_configure_ports_write.cpp \
           proxy_configure_health.cpp proxy_configure_health.h \
           proxy_configure_health_docker.h proxy_configure_kill_prepare.cpp \
           proxy_configure_kill_prepare.h proxy_configure_spawn.cpp \
           proxy_configure_spawn_args.h proxy_configure_spawn_detach.h \
           proxy_configure_coordinator_startup.cpp proxy_configure_coordinator_startup.h; do
    [[ -f "${CPP}/${f}" ]] && cp "${CPP}/${f}" "${dest}/" || true
  done
}

# --- agent-registry ---
AR="${REPOS}/cofiswarm-agent-registry"
log "Sprint 7: cofiswarm-agent-registry"
copy_registry_cpp "${AR}"
mkdir -p "${AR}/data/agents" "${AR}/schemas" "${AR}/cmd/cofiswarm-agent-registry" \
         "${AR}/internal/roster" "${AR}/internal/modes" "${AR}/internal/httpapi" "${AR}/configs"

cp "${MONO}"/config/agents/*.json "${AR}/data/agents/"
cp "${CPP}/agent.h" "${AR}/schemas/agent.h.reference"

python3 - "$SWARM" "${AR}/schemas/agent.json" <<'PY'
import json, sys
swarm = json.load(open(sys.argv[1]))
props = {
  "type": "object",
  "required": ["name", "port", "engine"],
  "properties": {
    "name": {"type": "string"},
    "port": {"type": "integer"},
    "engine": {"type": "string", "enum": ["llama", "mlx", "docker"]},
    "description": {"type": "string"},
    "backend": {"type": "string"},
    "model": {"type": "string"},
    "draft_model": {"type": "string"},
    "draft_max": {"type": "integer"},
    "inference_backend": {"type": "string"},
    "server_group": {"type": "string"},
    "system_prompt": {"type": "string"},
    "max_tokens": {"type": "integer"},
    "context": {"type": "integer"},
    "tags": {"type": "array", "items": {"type": "string"}},
  },
}
json.dump({"$schema": "https://json-schema.org/draft/2020-12/schema",
           "title": "CofiswarmAgent", **props}, open(sys.argv[2], "w"), indent=2)
PY

cat > "${AR}/go.mod" <<'MOD'
module github.com/keepdevops/cofiswarm-agent-registry

go 1.22
MOD

cat > "${AR}/internal/roster/store.go" <<'GO'
package roster

import (
	"encoding/json"
	"os"
	"sync"
)

type Agent struct {
	Name              string   `json:"name"`
	Port              int      `json:"port"`
	Engine            string   `json:"engine"`
	Description       string   `json:"description,omitempty"`
	Backend           string   `json:"backend,omitempty"`
	Model             string   `json:"model,omitempty"`
	DraftModel        string   `json:"draft_model,omitempty"`
	DraftMax          int      `json:"draft_max,omitempty"`
	InferenceBackend  string   `json:"inference_backend,omitempty"`
	SystemPrompt      string   `json:"system_prompt,omitempty"`
	ServerGroup       string   `json:"server_group,omitempty"`
	MaxTokens         int      `json:"max_tokens,omitempty"`
	Tags              []string `json:"tags,omitempty"`
}

type SwarmDoc struct {
	Agents      []Agent                `json:"agents"`
	Coordinator map[string]any         `json:"coordinator"`
}

type Store struct {
	mu           sync.RWMutex
	swarmPath    string
	overridePath string
	agents       []Agent
	modesConfig  map[string]any
	activeMode   string
}

func New(swarmPath, overridePath string) (*Store, error) {
	s := &Store{swarmPath: swarmPath, overridePath: overridePath, modesConfig: map[string]any{}}
	return s, s.Reload()
}

func (s *Store) Reload() error {
	b, err := os.ReadFile(s.swarmPath)
	if err != nil {
		return err
	}
	var doc SwarmDoc
	if err := json.Unmarshal(b, &doc); err != nil {
		return err
	}
	s.mu.Lock()
	s.agents = doc.Agents
	if doc.Coordinator != nil {
		if m, ok := doc.Coordinator["modes"].(map[string]any); ok {
			s.modesConfig = m
		}
		if dm, ok := doc.Coordinator["default_mode"].(string); ok {
			s.activeMode = dm
		}
	}
	s.mu.Unlock()
	if s.overridePath != "" {
		if ob, err := os.ReadFile(s.overridePath); err == nil {
			var ov struct {
				ActiveMode  string         `json:"active_mode"`
				ModesConfig map[string]any `json:"modes_config"`
			}
			if json.Unmarshal(ob, &ov) == nil {
				s.mu.Lock()
				if ov.ActiveMode != "" {
					s.activeMode = ov.ActiveMode
				}
				for k, v := range ov.ModesConfig {
					s.modesConfig[k] = v
				}
				s.mu.Unlock()
			}
		}
	}
	return nil
}

func (s *Store) persistOverrides() error {
	if s.overridePath == "" {
		return nil
	}
	s.mu.RLock()
	payload := map[string]any{
		"active_mode":  s.activeMode,
		"modes_config": s.modesConfig,
	}
	s.mu.RUnlock()
	b, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dirOf(s.overridePath), 0o755); err != nil {
		return err
	}
	return os.WriteFile(s.overridePath, b, 0o644)
}

func dirOf(p string) string {
	for i := len(p) - 1; i >= 0; i-- {
		if p[i] == '/' {
			return p[:i]
		}
	}
	return "."
}

func (s *Store) Agents() []Agent {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Agent, len(s.agents))
	copy(out, s.agents)
	return out
}

func (s *Store) AgentNames() []string {
	agents := s.Agents()
	out := make([]string, len(agents))
	for i, a := range agents {
		out[i] = a.nameFix()
	}
	return out
}

func (a Agent) nameFix() string { return a.Name }

func (s *Store) HasAgent(name string) bool {
	for _, a := range s.Agents() {
		if a.Name == name {
			return true
		}
	}
	return false
}

func (s *Store) SetPrompt(name, prompt string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.agents {
		if s.agents[i].Name == name {
			s.agents[i].SystemPrompt = prompt
			return true
		}
	}
	return false
}

func (s *Store) ActiveMode() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.activeMode
}

func (s *Store) SetActiveMode(name string) bool {
	if !isKnownMode(name) {
		return false
	}
	s.mu.Lock()
	s.activeMode = name
	s.mu.Unlock()
	_ = s.persistOverrides()
	return true
}

func (s *Store) ModesConfig() map[string]any {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]any, len(s.modesConfig))
	for k, v := range s.modesConfig {
		out[k] = v
	}
	return out
}

func (s *Store) ModeConfig(name string) (map[string]any, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	v, ok := s.modesConfig[name]
	if !ok {
		return nil, false
	}
	m, ok := v.(map[string]any)
	return m, ok
}

func (s *Store) PutModeAgents(modeName string, body map[string]any) error {
	s.mu.Lock()
	if s.modesConfig[modeName] == nil {
		s.modesConfig[modeName] = map[string]any{}
	}
	cfg, _ := s.modesConfig[modeName].(map[string]any)
	for _, key := range []string{"agents", "max_select", "synthesizer", "order"} {
		if v, ok := body[key]; ok {
			cfg[key] = v
		}
	}
	s.modesConfig[modeName] = cfg
	s.mu.Unlock()
	return s.persistOverrides()
}
GO

cat > "${AR}/internal/modes/catalog.go" <<'GO'
package modes

type Mode struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

var Catalog = []Mode{
	{Name: "flat", Description: "Broadcast the prompt to every agent in parallel; no reducer."},
	{Name: "pipeline", Description: "Sequential chain — each agent receives the previous agent's output."},
	{Name: "cascade", Description: "Mixture-of-agents — parallel broadcast then a synthesizer reduces all responses into one final answer."},
	{Name: "router", Description: "Classifier agent picks a subset; prompt is broadcast to those agents only."},
}

func Known(name string) bool {
	for _, m := range Catalog {
		if m.Name == name {
			return true
		}
	}
	return false
}

func Names() []string {
	out := make([]string, len(Catalog))
	for i, m := range Catalog {
		out[i] = m.Name
	}
	return out
}
GO

cat > "${AR}/internal/roster/modes.go" <<'GO'
package roster

func isKnownMode(name string) bool {
	switch name {
	case "flat", "pipeline", "cascade", "router":
		return true
	default:
		return false
	}
}

func BuildAgentsResponse(st *Store, modeName string) map[string]any {
	allNames := st.AgentNames()
	active := map[string]bool{}
	for _, n := range allNames {
		active[n] = true
	}
	cfg, _ := st.ModeConfig(modeName)
	var configured []any
	explicit := false
	if cfg != nil {
		if raw, ok := cfg["agents"].([]any); ok && len(raw) > 0 {
			configured = raw
			explicit = true
		}
	}
	effective := []string{}
	stale := []string{}
	emitted := map[string]bool{}
	if explicit {
		for _, item := range configured {
			n, ok := item.(string)
			if !ok {
				continue
			}
			if active[n] {
				if modeName == "pipeline" || !emitted[n] {
					effective = append(effective, n)
					emitted[n] = true
				}
			} else {
				stale = append(stale, n)
			}
		}
	} else {
		effective = append([]string(nil), allNames...)
	}
	out := map[string]any{
		"mode": modeName, "agents": effective,
		"configured_agents": configured, "stale": stale,
		"explicit": explicit, "available": allNames,
	}
	if cfg != nil {
		for _, key := range []string{"max_select", "synthesizer", "variant_policy", "preset",
			"synthesis_policy", "classifier_policy", "stage_context_chars", "order"} {
			if v, ok := cfg[key]; ok {
				out[key] = v
			}
		}
	}
	return out
}
GO

cat > "${AR}/internal/httpapi/server.go" <<'GO'
package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/keepdevops/cofiswarm-agent-registry/internal/modes"
	"github.com/keepdevops/cofiswarm-agent-registry/internal/roster"
)

type Server struct {
	store *roster.Store
}

func New(store *roster.Store) *Server { return &Server{store: store} }

func cors(w http.ResponseWriter) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, _ *http.Request) {
		cors(w)
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok", "engine": "swarm-matrix"})
	})
	mux.HandleFunc("/api/agents", func(w http.ResponseWriter, _ *http.Request) {
		cors(w)
		list := []map[string]any{}
		for _, a := range s.store.Agents() {
			obj := map[string]any{"name": a.Name, "port": a.Port, "engine": a.Engine}
			if a.Description != "" {
				obj["description"] = a.Description
			}
			if a.Backend != "" {
				obj["backend"] = a.Backend
			}
			if a.Model != "" {
				obj["model"] = a.Model
			}
			if a.DraftModel != "" {
				obj["draft_model"] = a.DraftModel
			}
			if a.DraftMax > 0 {
				obj["draft_max"] = a.DraftMax
			}
			if a.InferenceBackend != "" {
				obj["inference_backend"] = a.InferenceBackend
			}
			list = append(list, obj)
		}
		_ = json.NewEncoder(w).Encode(list)
	})
	mux.HandleFunc("/api/modes", func(w http.ResponseWriter, _ *http.Request) {
		cors(w)
		cur := s.store.ActiveMode()
		out := []map[string]any{}
		for _, m := range modes.Catalog {
			out = append(out, map[string]any{
				"name": m.Name, "description": m.Description, "active": m.Name == cur,
			})
		}
		_ = json.NewEncoder(w).Encode(out)
	})
	mux.HandleFunc("/api/modes/active", func(w http.ResponseWriter, r *http.Request) {
		cors(w)
		switch r.Method {
		case http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]string{"mode": s.store.ActiveMode()})
		case http.MethodPost:
			var body struct {
				Mode string `json:"mode"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Mode == "" {
				http.Error(w, `{"error":"missing mode"}`, http.StatusBadRequest)
				return
			}
			if !s.store.SetActiveMode(body.Mode) {
				w.WriteHeader(http.StatusNotFound)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"error": "unknown mode", "requested": body.Mode, "available": modes.Names(),
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]string{"mode": body.Mode})
		default:
			http.Error(w, "GET or POST", http.StatusMethodNotAllowed)
		}
	})
	mux.HandleFunc("/api/modes/", s.handleModeSub)
	mux.HandleFunc("/api/agents/", s.handleAgentSub)
	return mux
}

func (s *Server) handleModeSub(w http.ResponseWriter, r *http.Request) {
	cors(w)
	path := strings.TrimPrefix(r.URL.Path, "/api/modes/")
	parts := strings.Split(path, "/")
	if len(parts) != 2 || parts[1] != "agents" {
		http.NotFound(w, r)
		return
	}
	modeName := parts[0]
	if !modes.Known(modeName) {
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "unknown mode", "mode": modeName})
		return
	}
	switch r.Method {
	case http.MethodGet:
		_ = json.NewEncoder(w).Encode(roster.BuildAgentsResponse(s.store, modeName))
	case http.MethodPut:
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := s.store.PutModeAgents(modeName, body); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(roster.BuildAgentsResponse(s.store, modeName))
	default:
		http.Error(w, "GET or PUT", http.StatusMethodNotAllowed)
	}
}

func (s *Server) handleAgentSub(w http.ResponseWriter, r *http.Request) {
	cors(w)
	if r.Method != http.MethodPut {
		http.Error(w, "PUT only", http.StatusMethodNotAllowed)
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/api/agents/")
	parts := strings.Split(path, "/")
	if len(parts) != 2 || parts[1] != "prompt" {
		http.NotFound(w, r)
		return
	}
	name := parts[0]
	var body struct {
		SystemPrompt string `json:"system_prompt"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.SystemPrompt == "" {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "missing 'system_prompt' string"})
		return
	}
	if !s.store.HasAgent(name) {
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "unknown agent", "name": name})
		return
	}
	live := s.store.SetPrompt(name, body.SystemPrompt)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"name": name, "system_prompt": body.SystemPrompt,
		"persisted": false, "live": live, "note": "mirror to cofiswarm-config in sprint 13",
	})
}
GO

cat > "${AR}/cmd/cofiswarm-agent-registry/main.go" <<'GO'
package main

import (
	"flag"
	"log"
	"net/http"
	"os"

	"github.com/keepdevops/cofiswarm-agent-registry/internal/httpapi"
	"github.com/keepdevops/cofiswarm-agent-registry/internal/roster"
)

func main() {
	addr := flag.String("listen", ":8012", "listen address")
	swarm := flag.String("swarm-config", "", "swarm-config.json path")
	overrides := flag.String("state", "", "modes override json path")
	flag.Parse()
	if *swarm == "" {
		if v := os.Getenv("COFISWARM_SWARM_CONFIG"); v != "" {
			*swarm = v
		} else {
			*swarm = "/etc/cofiswarm/config/swarm-config.json"
		}
	}
	if *overrides == "" {
		if v := os.Getenv("COFISWARM_AGENT_REGISTRY_STATE"); v != "" {
			*overrides = v
		} else {
			*overrides = "/var/lib/cofiswarm/agent-registry/overrides.json"
		}
	}
	store, err := roster.New(*swarm, *overrides)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("agent-registry listening on %s (%d agents)", *addr, len(store.Agents()))
	log.Fatal(http.ListenAndServe(*addr, httpapi.New(store).Handler()))
}
GO

cat > "${AR}/configs/agent-registry.yaml.example" <<'YAML'
listen: ":8012"
swarm_config: /etc/cofiswarm/config/swarm-config.json
state: /var/lib/cofiswarm/agent-registry/overrides.json
YAML

mkdir -p "${AR}/test/standalone/var/lib/cofiswarm/agent-registry"
install -d "${FHS}/var/lib/cofiswarm/agent-registry"

# --- launcher ---
LA="${REPOS}/cofiswarm-launcher"
log "Sprint 7: cofiswarm-launcher"
copy_launcher_cpp "${LA}"
mkdir -p "${LA}/cmd/cofiswarm-launcher" "${LA}/internal/compose" "${LA}/internal/legacy" \
         "${LA}/scripts" "${LA}/compose/profiles" "${LA}/compose/migrations" "${LA}/spec"

cp "${MONO}/orchestration/lifecycle/launch.py" "${LA}/internal/legacy/"
cp "${MONO}/orchestration/lifecycle/full.py" "${LA}/internal/legacy/"
cp "${MONO}/orchestration/lifecycle/shutdown.py" "${LA}/internal/legacy/"
cp "${MONO}/scripts/brewctl" "${LA}/scripts/brewctl"
cp "${MONO}/bin/matrix.mjs" "${LA}/spec/launch-matrix.mjs.reference"
cp "${MONO}/orchestration/rag/migrations/001_init.sql" "${LA}/compose/migrations/"

cat > "${LA}/compose/docker-compose.yml" <<'YAML'
# Base compose — use profiles via cofiswarm-launcher (no posix_spawn).
name: cofiswarm

services:
  pgvector:
    image: pgvector/pgvector:pg16
    container_name: cofiswarm-pgvector
    profiles: ["8gb", "16gb", "32gb"]
    restart: unless-stopped
    environment:
      POSTGRES_USER: matrix
      POSTGRES_PASSWORD: matrix
      POSTGRES_DB: matrix_rag
    ports:
      - "5433:5432"
    volumes:
      - pgvector_data:/var/lib/postgresql/data
      - ./migrations:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U matrix -d matrix_rag"]
      interval: 5s
      timeout: 3s
      retries: 10

volumes:
  pgvector_data:
YAML

cat > "${LA}/compose/profiles/8gb.yml" <<'YAML'
# 8 GB RAM profile: RAG store + host-side infer (Metal). No llama in-container.
# Infer endpoints: gemma2b (scout) on host :8087 per infer-llama/profiles/gemma2b.env
services:
  pgvector:
    profiles: ["8gb"]
YAML

cat > "${LA}/go.mod" <<'MOD'
module github.com/keepdevops/cofiswarm-launcher

go 1.22
MOD

cat > "${LA}/internal/compose/run.go" <<'GO'
package compose

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
)

type Options struct {
	ComposeDir string
	Profile    string
	DryRun     bool
	Detach     bool
}

func Up(opts Options) error {
	if opts.ComposeDir == "" {
		return fmt.Errorf("compose dir required")
	}
	base := filepath.Join(opts.ComposeDir, "docker-compose.yml")
	args := []string{"compose", "-f", base}
	if opts.Profile != "" {
		prof := filepath.Join(opts.ComposeDir, "profiles", opts.Profile+".yml")
		if _, err := os.Stat(prof); err == nil {
			args = append(args, "-f", prof)
		}
		args = append(args, "--profile", opts.Profile)
	}
	args = append(args, "up")
	if opts.Detach {
		args = append(args, "-d")
	}
	cmd := exec.Command("docker", args...)
	cmd.Dir = opts.ComposeDir
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Env = os.Environ()
	if opts.DryRun {
		fmt.Println("docker", joinArgs(args))
		return nil
	}
	return cmd.Run()
}

func Down(opts Options) error {
	base := filepath.Join(opts.ComposeDir, "docker-compose.yml")
	args := []string{"compose", "-f", base, "down"}
	if opts.Profile != "" {
		args = append(args, "--profile", opts.Profile)
	}
	cmd := exec.Command("docker", args...)
	cmd.Dir = opts.ComposeDir
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if opts.DryRun {
		fmt.Println("docker", joinArgs(args))
		return nil
	}
	return cmd.Run()
}

func ConfigValidate(opts Options) error {
	base := filepath.Join(opts.ComposeDir, "docker-compose.yml")
	args := []string{"compose", "-f", base}
	if opts.Profile != "" {
		prof := filepath.Join(opts.ComposeDir, "profiles", opts.Profile+".yml")
		if _, err := os.Stat(prof); err == nil {
			args = append(args, "-f", prof)
		}
		args = append(args, "--profile", opts.Profile)
	}
	args = append(args, "config")
	cmd := exec.Command("docker", args...)
	cmd.Dir = opts.ComposeDir
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

func joinArgs(args []string) string {
	out := ""
	for i, a := range args {
		if i > 0 {
			out += " "
		}
		out += a
	}
	return out
}
GO

cat > "${LA}/cmd/cofiswarm-launcher/main.go" <<'GO'
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/keepdevops/cofiswarm-launcher/internal/compose"
)

func main() {
	composeDir := flag.String("compose-dir", "", "directory with docker-compose.yml")
	dryRun := flag.Bool("dry-run", false, "print docker command only")
	flag.Parse()
	if *composeDir == "" {
		if v := os.Getenv("COFISWARM_LAUNCHER_COMPOSE_DIR"); v != "" {
			*composeDir = v
		} else {
			exe, _ := os.Executable()
			*composeDir = filepath.Join(filepath.Dir(exe), "..", "compose")
		}
	}
	args := flag.Args()
	if len(args) < 2 {
		fmt.Fprintf(os.Stderr, "usage: cofiswarm-launcher profile up|down|config <8gb|16gb|32gb>\n")
		os.Exit(2)
	}
	if args[0] != "profile" {
		fmt.Fprintf(os.Stderr, "only 'profile' subcommand implemented\n")
		os.Exit(2)
	}
	profile := "8gb"
	if len(args) >= 3 {
		profile = args[2]
	}
	opts := compose.Options{ComposeDir: *composeDir, Profile: profile, DryRun: *dryRun, Detach: true}
	var err error
	switch args[1] {
	case "up":
		err = compose.Up(opts)
	case "down":
		err = compose.Down(opts)
	case "config":
		err = compose.ConfigValidate(opts)
	default:
		fmt.Fprintf(os.Stderr, "unknown action %q\n", args[1])
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "launcher: %v\n", err)
		os.Exit(1)
	}
}
GO

cat > "${LA}/spec/launch-matrix.md" <<'MD'
# Launch matrix (from bin/matrix.mjs)

Sprint 7 replaces `posix_spawn` process trees with:

1. **Host infer** — llama-server / mlx via FHS profiles (`cofiswarm-infer-*`)
2. **Docker compose** — `cofiswarm-launcher profile up 8gb` (pgvector + future control-plane)
3. **brewctl** — `scripts/brewctl` delegates to `internal/legacy/` until full port

Reference: `spec/launch-matrix.mjs.reference`
MD

for repo in agent-registry launcher; do
  cat > "${REPOS}/cofiswarm-${repo}/Makefile" <<MK
ROLE := ${repo}
.PHONY: build test test-standalone-layout
build:
	go build -o bin/cofiswarm-${repo} ./cmd/cofiswarm-${repo}
test: build test-standalone-layout
test-standalone-layout:
	./test/scripts/assert-layout.sh \$(ROLE)
MK
  if [[ -f "${REPOS}/cofiswarm-${repo}/.gitignore" ]] && ! grep -q '^bin/' "${REPOS}/cofiswarm-${repo}/.gitignore"; then
    echo "bin/" >> "${REPOS}/cofiswarm-${repo}/.gitignore"
  fi
done

if go_build; then
  (cd "${AR}" && go build -o bin/cofiswarm-agent-registry ./cmd/cofiswarm-agent-registry)
  (cd "${LA}" && go build -o bin/cofiswarm-launcher ./cmd/cofiswarm-launcher)
  log "dry-run gate: launcher profile up 8gb"
  "${LA}/bin/cofiswarm-launcher" -compose-dir "${LA}/compose" -dry-run profile up 8gb
else
  log "warn: go not found — skip build"
fi

log "Sprint 7 done"
