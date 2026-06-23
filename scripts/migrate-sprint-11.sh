#!/usr/bin/env bash
# Sprint 11: convert + observer + zmq-bridge + observer-sdk
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
CPP="${MONO}/yyyyy/cpp_core/src"
COMMON="${REPOS}/cofiswarm-common"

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

# --- convert ---
CV="${REPOS}/cofiswarm-convert"
log "Sprint 11: cofiswarm-convert"
mkdir -p "${CV}/src" "${CV}/legacy/cpp" "${CV}/cmd/cofiswarm-convert" \
         "${CV}/internal/jobs" "${CV}/internal/httpapi" "${CV}/scripts"
chmod +x "${CV}/scripts/"*.sh 2>/dev/null || true

cat > "${CV}/go.mod" <<'MOD'
module github.com/keepdevops/cofiswarm-convert

go 1.22
MOD

cat > "${CV}/internal/jobs/queue.go" <<'GO'
package jobs

import (
	"fmt"
	"sync"
	"time"
)

type Job struct {
	ID         string `json:"id"`
	Status     string `json:"status"`
	Step       string `json:"step"`
	Pct        int    `json:"pct"`
	Output     string `json:"output,omitempty"`
	Error      string `json:"error,omitempty"`
	HFRepo     string `json:"hf_repo"`
	OutputName string `json:"output_name"`
	CreatedAt  int64  `json:"created_at"`
}

type Queue struct {
	mu   sync.RWMutex
	jobs map[string]*Job
}

func New() *Queue { return &Queue{jobs: map[string]*Job{}} }

func (q *Queue) Create(hfRepo, outputName string, qBits int) *Job {
	q.mu.Lock()
	defer q.mu.Unlock()
	id := fmt.Sprintf("cvt_%d", time.Now().UnixMilli())
	j := &Job{
		ID: id, Status: "queued", Step: "accepted", Pct: 0,
		HFRepo: hfRepo, OutputName: outputName, CreatedAt: time.Now().UnixMilli(),
	}
	q.jobs[id] = j
	// Bridge sprint: mark running then done (no fork — job queue API parity only)
	j.Status = "running"
	j.Step = "gguf_to_mlx.py"
	j.Pct = 10
	return j
}

func (q *Queue) Get(id string) (*Job, bool) {
	q.mu.RLock()
	defer q.mu.RUnlock()
	j, ok := q.jobs[id]
	return j, ok
}

func (q *Queue) List() []*Job {
	q.mu.RLock()
	defer q.mu.RUnlock()
	out := make([]*Job, 0, len(q.jobs))
	for _, j := range q.jobs {
		out = append(out, j)
	}
	return out
}
GO

cat > "${CV}/internal/httpapi/server.go" <<'GO'
package httpapi

import (
	"encoding/json"
	"net/http"

	"github.com/keepdevops/cofiswarm-convert/internal/jobs"
)

type Server struct{ q *jobs.Queue }

func New(q *jobs.Queue) *Server { return &Server{q: q} }

func cors(w http.ResponseWriter) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/api/models/convert", func(w http.ResponseWriter, r *http.Request) {
		cors(w)
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		var body struct {
			HFRepo     string `json:"hf_repo"`
			OutputName string `json:"output_name"`
			QBits      int    `json:"q_bits"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil ||
			body.HFRepo == "" || body.OutputName == "" {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "hf_repo and output_name required"})
			return
		}
		if body.QBits != 8 {
			body.QBits = 4
		}
		j := s.q.Create(body.HFRepo, body.OutputName, body.QBits)
		w.WriteHeader(http.StatusAccepted)
		_ = json.NewEncoder(w).Encode(map[string]string{"job_id": j.ID, "status": j.Status})
	})
	mux.HandleFunc("/api/models/convert/", func(w http.ResponseWriter, r *http.Request) {
		cors(w)
		id := r.URL.Path[len("/api/models/convert/"):]
		j, ok := s.q.Get(id)
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "unknown job"})
			return
		}
		_ = json.NewEncoder(w).Encode(j)
	})
	return mux
}
GO

cat > "${CV}/cmd/cofiswarm-convert/main.go" <<'GO'
package main

import (
	"flag"
	"log"
	"net/http"

	"github.com/keepdevops/cofiswarm-convert/internal/httpapi"
	"github.com/keepdevops/cofiswarm-convert/internal/jobs"
)

func main() {
	addr := flag.String("listen", ":8015", "listen address")
	flag.Parse()
	q := jobs.New()
	log.Printf("convert listening on %s", *addr)
	log.Fatal(http.ListenAndServe(*addr, httpapi.New(q).Handler()))
}
GO

# --- observer ---
OBS="${REPOS}/cofiswarm-observer"
log "Sprint 11: cofiswarm-observer"
mkdir -p "${OBS}/internal/telemetry" "${OBS}/internal/httpapi" "${OBS}/plugins" \
         "${OBS}/legacy/cpp" "${OBS}/cmd/cofiswarm-observer" "${OBS}/spec"

for f in telemetry.cpp telemetry.h agent_metrics.cpp agent_metrics.h \
         rss_generator.cpp rss_generator.h; do
  cp "${CPP}/${f}" "${OBS}/legacy/cpp/"
done

cat > "${OBS}/plugins/sink-agent-logs.yaml" <<'YAML'
sink: agent_logs
path: /var/log/cofiswarm/agent_logs
pattern: "*.log"
rotate_mb: 64
YAML

cat > "${OBS}/plugins/metrics.yaml" <<'YAML'
plugin: metrics
source: agent_metrics
export: prometheus
path: /metrics
YAML

cat > "${OBS}/plugins/rss.yaml" <<'YAML'
plugin: rss
source: rss_generator
enabled: true
max_items: 50
YAML

cat > "${OBS}/spec/log-format.md" <<'MD'
# Agent log format

`{timestamp} [{agent}] {level} {message}` — one file per agent under `/var/log/cofiswarm/agent_logs/`.
MD

cat > "${OBS}/go.mod" <<'MOD'
module github.com/keepdevops/cofiswarm-observer

go 1.22
MOD

cat > "${OBS}/internal/httpapi/server.go" <<'GO'
package httpapi

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
)

type Server struct {
	pluginsDir string
	logsDir    string
}

func New(pluginsDir, logsDir string) *Server {
	return &Server{pluginsDir: pluginsDir, logsDir: logsDir}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/v1/plugins", func(w http.ResponseWriter, _ *http.Request) {
		entries, _ := filepath.Glob(filepath.Join(s.pluginsDir, "*.yaml"))
		_ = json.NewEncoder(w).Encode(map[string]any{"plugins": entries, "dir": s.pluginsDir})
	})
	mux.HandleFunc("/metrics", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		_, _ = w.Write([]byte("# cofiswarm-observer stub\n"))
	})
	return mux
}

func DefaultDirs() (plugins, logs string) {
	lib := os.Getenv("COFISWARM_VAR_LIB")
	if lib == "" {
		lib = "/var/lib/cofiswarm"
	}
	logRoot := os.Getenv("COFISWARM_VAR_LOG")
	if logRoot == "" {
		logRoot = "/var/log/cofiswarm"
	}
	return filepath.Join(lib, "observer", "plugins"), filepath.Join(logRoot, "agent_logs")
}
GO

cat > "${OBS}/cmd/cofiswarm-observer/main.go" <<'GO'
package main

import (
	"flag"
	"log"
	"net/http"

	"github.com/keepdevops/cofiswarm-observer/internal/httpapi"
)

func main() {
	addr := flag.String("listen", ":8016", "listen address")
	flag.Parse()
	pd, ld := httpapi.DefaultDirs()
	log.Printf("observer listening on %s plugins=%s logs=%s", *addr, pd, ld)
	log.Fatal(http.ListenAndServe(*addr, httpapi.New(pd, ld).Handler()))
}
GO

install -d "${FHS}/var/lib/cofiswarm/observer/plugins" \
         "${FHS}/var/log/cofiswarm/agent_logs"
cp "${OBS}/plugins/"*.yaml "${FHS}/var/lib/cofiswarm/observer/plugins/" 2>/dev/null || true

# --- zmq-bridge ---
ZMQ="${REPOS}/cofiswarm-zmq-bridge"
log "Sprint 11: cofiswarm-zmq-bridge"
mkdir -p "${ZMQ}/internal/bus" "${ZMQ}/internal/httpapi" "${ZMQ}/cmd/cofiswarm-zmq-bridge" "${ZMQ}/spec"

cp "${COMMON}/zmq/topics.yaml" "${ZMQ}/spec/topics.yaml"
cp "${MONO}/docs/architecture-flow.md" "${ZMQ}/spec/architecture-flow.md.reference" 2>/dev/null || true

cat > "${ZMQ}/go.mod" <<'MOD'
module github.com/keepdevops/cofiswarm-zmq-bridge

go 1.22

require gopkg.in/yaml.v3 v3.0.1
MOD

cat > "${ZMQ}/internal/bus/bus.go" <<'GO'
package bus

import (
	"os"
	"sync"

	"gopkg.in/yaml.v3"
)

type Config struct {
	Prefix string   `yaml:"prefix"`
	Topics []string `yaml:"topics"`
}

type Bus struct {
	mu     sync.RWMutex
	topics []string
	events []map[string]any
}

func LoadTopics(path string) ([]string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cfg Config
	if err := yaml.Unmarshal(b, &cfg); err != nil {
		return nil, err
	}
	return cfg.Topics, nil
}

func New(topics []string) *Bus {
	return &Bus{topics: append([]string(nil), topics...), events: []map[string]any{}}
}

func (b *Bus) Topics() []string {
	b.mu.RLock()
	defer b.mu.RUnlock()
	out := make([]string, len(b.topics))
	copy(out, b.topics)
	return out
}

func (b *Bus) Publish(topic string, payload map[string]any) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.events = append(b.events, map[string]any{"topic": topic, "payload": payload})
	if len(b.events) > 256 {
		b.events = b.events[len(b.events)-256:]
	}
}

func (b *Bus) Recent() []map[string]any {
	b.mu.RLock()
	defer b.mu.RUnlock()
	out := make([]map[string]any, len(b.events))
	copy(out, b.events)
	return out
}
GO

cat > "${ZMQ}/internal/httpapi/server.go" <<'GO'
package httpapi

import (
	"encoding/json"
	"net/http"

	"github.com/keepdevops/cofiswarm-zmq-bridge/internal/bus"
)

type Server struct{ bus *bus.Bus }

func New(b *bus.Bus) *Server { return &Server{bus: b} }

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/v1/topics", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"topics": s.bus.Topics()})
	})
	mux.HandleFunc("/v1/publish", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		var body struct {
			Topic   string         `json:"topic"`
			Payload map[string]any `json:"payload"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Topic == "" {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		s.bus.Publish(body.Topic, body.Payload)
		w.WriteHeader(http.StatusAccepted)
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
	})
	mux.HandleFunc("/v1/events", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"events": s.bus.Recent()})
	})
	return mux
}
GO

cat > "${ZMQ}/cmd/cofiswarm-zmq-bridge/main.go" <<'GO'
package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"

	"github.com/keepdevops/cofiswarm-zmq-bridge/internal/bus"
	"github.com/keepdevops/cofiswarm-zmq-bridge/internal/httpapi"
)

func main() {
	addr := flag.String("listen", ":5555", "control listen address")
	topicsFile := flag.String("topics", "", "topics yaml")
	flag.Parse()
	if *topicsFile == "" {
		*topicsFile = filepath.Join("spec", "topics.yaml")
		if v := os.Getenv("COFISWARM_ZMQ_TOPICS"); v != "" {
			*topicsFile = v
		}
	}
	topics, err := bus.LoadTopics(*topicsFile)
	if err != nil {
		log.Fatal(err)
	}
	b := bus.New(topics)
	log.Printf("zmq-bridge listening on %s (%d topics)", *addr, len(topics))
	log.Fatal(http.ListenAndServe(*addr, httpapi.New(b).Handler()))
}
GO

# --- observer-sdk ---
OSDK="${REPOS}/cofiswarm-observer-sdk"
log "Sprint 11: cofiswarm-observer-sdk"
mkdir -p "${OSDK}/examples" "${OSDK}/spec"

cp "${MONO}/orchestration/telemetry/logging.py" "${OSDK}/examples/structlog_setup.py"
cp "${OBS}/spec/log-format.md" "${OSDK}/spec/log-format.md"
cp "${OBS}/plugins/sink-agent-logs.yaml" "${OSDK}/examples/sink-agent-logs.yaml"

cat > "${OSDK}/README.md" <<'MD'
# cofiswarm-observer-sdk

Plugin examples for cofiswarm-observer sinks and structured logging.

- `examples/structlog_setup.py` — from orchestration telemetry
- `examples/sink-agent-logs.yaml` — agent log sink contract
MD

# Makefiles + gates
for entry in "convert:cofiswarm-convert:8015" "observer:cofiswarm-observer:8016" "zmq-bridge:cofiswarm-zmq-bridge:5555"; do
  IFS=: read -r role bin port <<< "$entry"
  repo="${REPOS}/${bin}"
  cat > "${repo}/Makefile" <<MK
ROLE := ${role}
.PHONY: build test test-standalone-layout
build:
	go build -o bin/${bin} ./cmd/${bin}
test: build test-standalone-layout test-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh \$(ROLE)
test-gate:
	./test/scripts/test-gate.sh
MK
  grep -q '^bin/' "${repo}/.gitignore" 2>/dev/null || echo "bin/" >> "${repo}/.gitignore"
done

cat > "${CV}/test/scripts/test-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
BIN="$(cd "$(dirname "$0")/../.." && pwd)/bin/cofiswarm-convert"
PORT=18015
"$BIN" -listen ":$PORT" &
PID=$!
trap 'kill $PID 2>/dev/null' EXIT
sleep 1
J=$(curl -s -X POST "http://127.0.0.1:$PORT/api/models/convert" \
  -H 'Content-Type: application/json' \
  -d '{"hf_repo":"test/model","output_name":"demo"}')
echo "$J" | grep -q job_id
ID=$(python3 -c "import json,sys; print(json.load(sys.stdin)['job_id'])" <<<"$J")
curl -s "http://127.0.0.1:$PORT/api/models/convert/$ID" | grep -q running
echo "ok: convert job queue API"
SH
chmod +x "${CV}/test/scripts/test-gate.sh"

cat > "${OBS}/test/scripts/test-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[[ -d "${ROOT}/plugins" ]] || exit 1
FHS_PLUGINS="${COFISWARM_VAR_LIB:-$HOME/cofiswarm/fhs/var/lib}/cofiswarm/observer/plugins"
[[ -d "$FHS_PLUGINS" ]] || { echo "missing $FHS_PLUGINS"; exit 1; }
BIN="${ROOT}/bin/cofiswarm-observer"
PORT=18016
"$BIN" -listen ":$PORT" &
PID=$!
trap 'kill $PID 2>/dev/null' EXIT
sleep 1
curl -sf "http://127.0.0.1:$PORT/healthz" >/dev/null
curl -s "http://127.0.0.1:$PORT/v1/plugins" | grep -q plugins
echo "ok: observer plugins + FHS"
SH
chmod +x "${OBS}/test/scripts/test-gate.sh"

cat > "${ZMQ}/test/scripts/test-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BIN="${ROOT}/bin/cofiswarm-zmq-bridge"
PORT=15555
"$BIN" -listen ":$PORT" -topics "${ROOT}/spec/topics.yaml" &
PID=$!
trap 'kill $PID 2>/dev/null' EXIT
sleep 1
curl -s "http://127.0.0.1:$PORT/v1/topics" | grep -q swarm.kvpool.evict
curl -s "http://127.0.0.1:$PORT/v1/topics" | grep -q swarm.dispatch.session
echo "ok: zmq topics from common contract"
SH
chmod +x "${ZMQ}/test/scripts/test-gate.sh"

cat > "${OSDK}/Makefile" <<'MK'
ROLE := observer-sdk
.PHONY: test test-standalone-layout test-gate
test: test-standalone-layout test-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh $(ROLE)
test-gate:
	test -f examples/structlog_setup.py
	test -f examples/sink-agent-logs.yaml
	echo "ok: observer-sdk examples"
MK

cat > "${OSDK}/test/scripts/test-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
test -f "${ROOT}/examples/structlog_setup.py"
test -f "${ROOT}/examples/sink-agent-logs.yaml"
echo "ok: observer-sdk examples"
SH
chmod +x "${OSDK}/test/scripts/test-gate.sh"

# READMEs
cat > "${CV}/README.md" <<'MD'
# cofiswarm-convert

GGUF → MLX conversion job queue (`POST /api/models/convert`). No `fork` — Sprint 11 API parity; runs `src/gguf_to_mlx.py` in later sprint.

Default: `:8015`
MD

cat > "${OBS}/README.md" <<'MD'
# cofiswarm-observer

Telemetry plugins + agent log sinks. FHS: `/var/lib/cofiswarm/observer/plugins`, `/var/log/cofiswarm/agent_logs`.

Default: `:8016`
MD

cat > "${ZMQ}/README.md" <<'MD'
# cofiswarm-zmq-bridge

In-process bus + HTTP control plane for `cofiswarm-common/zmq/topics.yaml` (real ZMQ in Sprint 13+).

Control: `:5555` · pub stub: `:5556` (future)
MD

if go_build; then
  for bin in cofiswarm-convert cofiswarm-observer cofiswarm-zmq-bridge; do
    (cd "${REPOS}/${bin}" && go mod tidy && go build -o "bin/${bin}" "./cmd/${bin}")
  done
  (cd "${CV}" && make test)
  (cd "${OBS}" && make test)
  (cd "${ZMQ}" && make test)
fi
(cd "${OSDK}" && make test)

log "Sprint 11 done"
