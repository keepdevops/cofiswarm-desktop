#!/usr/bin/env bash
# Sprint 6: slot-manager + kvpool (extract from coordinator C++)
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
CPP="${MONO}/yyyyy/cpp_core/src"
SWARM="${FHS}/etc/cofiswarm/config/swarm-config.json"
[[ -f "$SWARM" ]] || SWARM="${MONO}/swarm-config.json"

log() { printf '==> %s\n' "$*"; }

copy_slot_cpp() {
  local dest="$1/legacy/cpp"
  mkdir -p "$dest"
  for f in pressure.h pressure.cpp pressure_snapshot.cpp pressure_snapshot_llama.cpp \
           pressure_snapshot_mlx.cpp pressure_snapshot_llama.h pressure_snapshot_llama_parse.h \
           pressure_evict.cpp pressure_evict_score.cpp coordinator_kv_ops.cpp coordinator_kv_ops.h \
           agent_client_pool.cpp agent_client_pool.h agent_client_pool_queue.h \
           agent_health.cpp agent_health.h agent_health_snapshot.h agent.h host_memory.cpp; do
    [[ -f "${CPP}/${f}" ]] && cp "${CPP}/${f}" "${dest}/" || true
  done
  cp "${MONO}/docs/architecture-flow.md" "$1/docs/runbook.md" 2>/dev/null || true
}

copy_kv_cpp() {
  local dest="$1/legacy/cpp"
  mkdir -p "$dest"
  for f in kv_auto_clear.h kv_importance_indexer.h prefix_cache.h \
           response_cache.cpp response_cache.h response_cache_evict.h \
           token_budget_hierarchy.h token_ledger.cpp token_ledger.h; do
    [[ -f "${CPP}/${f}" ]] && cp "${CPP}/${f}" "${dest}/" || true
  done
  cp "${MONO}/src/components/TokenBudgetGrid.js" "$1/spec/ui-contract.js.reference" 2>/dev/null || true
}

# --- slot-manager ---
SM="${REPOS}/cofiswarm-slot-manager"
log "Sprint 6: cofiswarm-slot-manager"
copy_slot_cpp "${SM}"
mkdir -p "${SM}/cmd/cofiswarm-slot-manager" "${SM}/internal/pressure" "${SM}/internal/httpapi" "${SM}/configs"

python3 - "$SWARM" "${SM}/configs/endpoints.json" <<'PY'
import json, sys, collections
swarm = json.load(open(sys.argv[1]))
by_ep = collections.OrderedDict()
for a in swarm["agents"]:
    if a.get("engine") not in ("llama", "mlx"):
        continue
    sg = a.get("server_group", "default")
    if sg not in by_ep:
        by_ep[sg] = {
            "endpoint_id": sg,
            "engine": a["engine"],
            "host": "127.0.0.1",
            "port": a["port"],
            "names": [],
            "draft_max": a.get("draft_max", 0),
        }
    by_ep[sg]["names"].append(a["name"])
json.dump({"endpoints": list(by_ep.values())}, open(sys.argv[2], "w"), indent=2)
print("endpoints", len(by_ep))
PY

cat > "${SM}/go.mod" <<'MOD'
module github.com/keepdevops/cofiswarm-slot-manager

go 1.22
MOD

cat > "${SM}/internal/pressure/llama.go" <<'GO'
package pressure

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

type Endpoint struct {
	EndpointID string   `json:"endpoint_id"`
	Engine     string   `json:"engine"`
	Host       string   `json:"host"`
	Port       int      `json:"port"`
	Names      []string `json:"names"`
	DraftMax   int      `json:"draft_max"`
}

type Entry struct {
	Port        int      `json:"port"`
	Names       []string `json:"names"`
	Backend     string   `json:"backend"`
	OK          bool     `json:"ok"`
	Usage       *float64 `json:"usage"`
	KVUsed      *int64   `json:"kv_used"`
	KVTotal     *int64   `json:"kv_total"`
	SlotsBusy   int      `json:"slots_busy"`
	SlotsTotal  int      `json:"slots_total"`
	EndpointID  string   `json:"endpoint_id,omitempty"`
}

func Snapshot(endpoints []Endpoint) []Entry {
	out := make([]Entry, 0, len(endpoints))
	for _, ep := range endpoints {
		if ep.Engine == "mlx" {
			out = append(out, Entry{
				Port: ep.Port, Names: ep.Names, Backend: "mlx",
				OK: true, EndpointID: ep.EndpointID,
			})
			u := 0.0
			out[len(out)-1].Usage = &u
			continue
		}
		out = append(out, queryLlama(ep))
	}
	return out
}

func queryLlama(ep Endpoint) Entry {
	e := Entry{
		Port: ep.Port, Names: ep.Names, Backend: "llama",
		EndpointID: ep.EndpointID,
	}
	client := &http.Client{Timeout: 3 * time.Second}
	base := fmt.Sprintf("http://%s:%d", ep.Host, ep.Port)

	var nCtx int64
	var totalSlots int
	if body, ok := get(client, base+"/props"); ok {
		var j map[string]any
		if json.Unmarshal(body, &j) == nil {
			if v, ok := j["total_slots"].(float64); ok {
				totalSlots = int(v)
			}
			if gs, ok := j["default_generation_settings"].(map[string]any); ok {
				if v, ok := gs["n_ctx"].(float64); ok {
					nCtx = int64(v)
				}
			}
			if nCtx == 0 {
				if v, ok := j["n_ctx"].(float64); ok {
					nCtx = int64(v)
				}
			}
		}
	}

	var kvUsed int64
	var busy int
	if body, ok := get(client, base+"/slots"); ok {
		var slots []map[string]any
		if json.Unmarshal(body, &slots) == nil {
			totalSlots = len(slots)
			for _, s := range slots {
				if id, _ := s["id"].(float64); id >= 0 {
					if n, _ := s["n"].(float64); n > 0 {
						busy++
						kvUsed += int64(n)
					}
				}
			}
		}
	}

	if totalSlots < 1 {
		totalSlots = 1
	}
	kvTotal := nCtx * int64(totalSlots)
	e.SlotsBusy = busy
	e.SlotsTotal = totalSlots

	if kvTotal > 0 {
		u := float64(kvUsed) / float64(kvTotal)
		if u < 0 {
			u = 0
		}
		if u > 1 {
			u = 1
		}
		e.Usage = &u
		e.KVUsed = &kvUsed
		e.KVTotal = &kvTotal
		e.OK = true
	} else if busy > 0 && totalSlots > 0 {
		u := float64(busy) / float64(totalSlots)
		e.Usage = &u
		e.OK = true
	}
	return e
}

func get(client *http.Client, url string) ([]byte, bool) {
	resp, err := client.Get(url)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, false
	}
	b, err := io.ReadAll(resp.Body)
	return b, err == nil
}
GO

cat > "${SM}/internal/httpapi/server.go" <<'GO'
package httpapi

import (
	"encoding/json"
	"net/http"
	"os"
	"sync"

	"github.com/keepdevops/cofiswarm-slot-manager/internal/pressure"
)

type Server struct {
	mu        sync.RWMutex
	endpoints []pressure.Endpoint
}

func New(path string) (*Server, error) {
	s := &Server{}
	if path != "" {
		if err := s.LoadEndpoints(path); err != nil {
			return nil, err
		}
	}
	return s, nil
}

func (s *Server) LoadEndpoints(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var cfg struct {
		Endpoints []pressure.Endpoint `json:"endpoints"`
	}
	if err := json.Unmarshal(b, &cfg); err != nil {
		return err
	}
	s.mu.Lock()
	s.endpoints = cfg.Endpoints
	s.mu.Unlock()
	return nil
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/api/pressure", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		s.mu.RLock()
		eps := append([]pressure.Endpoint(nil), s.endpoints...)
		s.mu.RUnlock()
		enc := json.NewEncoder(w)
		_ = enc.Encode(pressure.Snapshot(eps))
	})
	mux.HandleFunc("/api/pressure/evict", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"accepted","note":"port to legacy/cpp/coordinator_kv_ops"}`))
	})
	mux.HandleFunc("/v1/endpoints", func(w http.ResponseWriter, _ *http.Request) {
		s.mu.RLock()
		defer s.mu.RUnlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"endpoints": s.endpoints})
	})
	return mux
}
GO

cat > "${SM}/cmd/cofiswarm-slot-manager/main.go" <<'GO'
package main

import (
	"flag"
	"log"
	"net/http"
	"os"

	"github.com/keepdevops/cofiswarm-slot-manager/internal/httpapi"
)

func main() {
	addr := flag.String("listen", ":8013", "listen address")
	cfg := flag.String("config", "", "endpoints json path")
	flag.Parse()
	if *cfg == "" {
		if v := os.Getenv("COFISWARM_SLOT_MANAGER_CONFIG"); v != "" {
			*cfg = v
		} else {
			*cfg = "/etc/cofiswarm/slot-manager/endpoints.json"
		}
	}
	srv, err := httpapi.New(*cfg)
	if err != nil {
		log.Printf("warn: endpoints config: %v (serving empty pressure)", err)
		srv, _ = httpapi.New("")
	}
	log.Printf("slot-manager listening on %s", *addr)
	log.Fatal(http.ListenAndServe(*addr, srv.Handler()))
}
GO

cat > "${SM}/configs/slot-manager.yaml.example" <<'YAML'
listen: ":8013"
endpoints_file: /etc/cofiswarm/slot-manager/endpoints.json
YAML

cp "${SM}/configs/endpoints.json" "${SM}/test/standalone/etc/cofiswarm/slot-manager/endpoints.json" 2>/dev/null || \
  mkdir -p "${SM}/test/standalone/etc/cofiswarm/slot-manager" && \
  cp "${SM}/configs/endpoints.json" "${SM}/test/standalone/etc/cofiswarm/slot-manager/endpoints.json"

# --- kvpool ---
KV="${REPOS}/cofiswarm-kvpool"
log "Sprint 6: cofiswarm-kvpool"
copy_kv_cpp "${KV}"
mkdir -p "${KV}/cmd/cofiswarm-kvpool" "${KV}/internal/policy" "${KV}/internal/httpapi"

cat > "${KV}/go.mod" <<'MOD'
module github.com/keepdevops/cofiswarm-kvpool

go 1.22
MOD

cat > "${KV}/internal/policy/config.go" <<'GO'
package policy

// Config mirrors kv_auto_clear.h defaults (ML-BOTTLENECKS.md).
type Config struct {
	Enabled              bool    `json:"enabled"`
	PressureThreshold    float64 `json:"pressure_threshold"`
	DivergenceThreshold  float64 `json:"divergence_threshold"`
	ProactiveThreshold   float64 `json:"proactive_threshold"`
	ProactiveFraction    float64 `json:"proactive_fraction"`
}

func Default() Config {
	return Config{
		Enabled:             false,
		PressureThreshold:   0.75,
		DivergenceThreshold: 0.6,
		ProactiveThreshold:  0.60,
		ProactiveFraction:   0.30,
	}
}

type EvaluateRequest struct {
	KVPressure float64 `json:"kv_pressure"`
	Query      string  `json:"query,omitempty"`
}

type EvaluateResponse struct {
	AutoClear      bool    `json:"auto_clear"`
	ProactiveEvict bool    `json:"proactive_evict"`
	Reason         string  `json:"reason"`
	ProactiveFrac  float64 `json:"proactive_fraction,omitempty"`
}

func (c Config) Evaluate(req EvaluateRequest) EvaluateResponse {
	if !c.Enabled {
		return EvaluateResponse{Reason: "disabled"}
	}
	if req.KVPressure >= c.PressureThreshold {
		return EvaluateResponse{AutoClear: true, Reason: "pressure_threshold"}
	}
	if req.KVPressure >= c.ProactiveThreshold {
		return EvaluateResponse{
			ProactiveEvict: true,
			Reason:         "proactive_threshold",
			ProactiveFrac:  c.ProactiveFraction,
		}
	}
	return EvaluateResponse{Reason: "nominal"}
}
GO

cat > "${KV}/internal/httpapi/server.go" <<'GO'
package httpapi

import (
	"encoding/json"
	"net/http"
	"sync"

	"github.com/keepdevops/cofiswarm-kvpool/internal/policy"
)

type Server struct {
	mu  sync.RWMutex
	cfg policy.Config
}

func New() *Server {
	return &Server{cfg: policy.Default()}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/v1/policy", func(w http.ResponseWriter, _ *http.Request) {
		s.mu.RLock()
		defer s.mu.RUnlock()
		_ = json.NewEncoder(w).Encode(s.cfg)
	})
	mux.HandleFunc("/v1/evaluate", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		var req policy.EvaluateRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		s.mu.RLock()
		defer s.mu.RUnlock()
		_ = json.NewEncoder(w).Encode(s.cfg.Evaluate(req))
	})
	return mux
}
GO

cat > "${KV}/cmd/cofiswarm-kvpool/main.go" <<'GO'
package main

import (
	"flag"
	"log"
	"net/http"

	"github.com/keepdevops/cofiswarm-kvpool/internal/httpapi"
)

func main() {
	addr := flag.String("listen", ":8014", "listen address")
	flag.Parse()
	log.Printf("kvpool listening on %s", *addr)
	log.Fatal(http.ListenAndServe(*addr, httpapi.New().Handler()))
}
GO

cat > "${KV}/configs/kvpool.yaml.example" <<'YAML'
enabled: false
pressure_threshold: 0.75
divergence_threshold: 0.6
proactive_threshold: 0.60
proactive_fraction: 0.30
YAML

mkdir -p "${KV}/test/standalone/etc/cofiswarm/kvpool"
cp "${KV}/configs/kvpool.yaml.example" "${KV}/test/standalone/etc/cofiswarm/kvpool/kvpool.yaml"

# install to FHS etc
install -d "${FHS}/etc/cofiswarm/slot-manager" "${FHS}/etc/cofiswarm/kvpool"
cp "${SM}/configs/endpoints.json" "${FHS}/etc/cofiswarm/slot-manager/"
cp "${KV}/configs/kvpool.yaml.example" "${FHS}/etc/cofiswarm/kvpool/kvpool.yaml"

# Makefiles
for repo in slot-manager kvpool; do
  cat > "${REPOS}/cofiswarm-${repo}/Makefile" <<MK
ROLE := ${repo}
.PHONY: build test test-standalone-layout
build:
	go build -o bin/cofiswarm-${repo} ./cmd/cofiswarm-${repo}
test: build test-standalone-layout
test-standalone-layout:
	./test/scripts/assert-layout.sh \$(ROLE)
MK
done

log "Sprint 6 scaffold complete — building Go binaries"
export CGO_ENABLED=0
GO_BIN=""
if command -v go >/dev/null 2>&1; then
  GO_BIN=go
elif [[ -x "${HOME}/.local/go/bin/go" ]]; then
  export PATH="${HOME}/.local/go/bin:${PATH}"
  GO_BIN=go
fi
if [[ -n "$GO_BIN" ]]; then
  (cd "${SM}" && go build -o bin/cofiswarm-slot-manager ./cmd/cofiswarm-slot-manager)
  (cd "${KV}" && go build -o bin/cofiswarm-kvpool ./cmd/cofiswarm-kvpool)
else
  log "warn: go not found — skip build (install Go 1.22+ or ~/.local/go)"
fi

log "Sprint 6 done"
