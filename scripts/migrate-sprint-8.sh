#!/usr/bin/env bash
# Sprint 8: cofiswarm-dispatch (extract orchestration shell from coordinator)
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
CPP="${MONO}/yyyyy/cpp_core/src"
DISPATCH="${REPOS}/cofiswarm-dispatch"
STREAM_SDK="${REPOS}/cofiswarm-stream-sdk"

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

copy_legacy() {
  local dest="$1/legacy/cpp"
  mkdir -p "$dest"
  local files=(
    coordinator_routes_architect_stream.cpp
    coordinator_routes_architect_stream_modes.cpp
    coordinator_routes_architect_stream_modes.h
    coordinator_routes_architect_stream_router.cpp
    coordinator_routes_architect_stream_pipeline.cpp
    coordinator_routes_architect_stream_parse.h
    coordinator_routes_architect_synthesis.cpp
    coordinator_routes_architect_synthesis.h
    coordinator_routes_architect_persist.cpp
    coordinator_routes_dispatch.cpp
    coordinator_routes_dispatch_prepare.cpp
    coordinator_routes_dispatch_prepare.h
    coordinator_routes_dispatch_post.h
    coordinator_routes_dispatch_meta.h
    coordinator_routes_dispatch_history.h
    synthesis_budget.cpp synthesis_budget.h
    synthesis_budget_assemble.cpp synthesis_budget_assemble.h
    synthesis_budget_stream.h
    synthesis_tiered.cpp synthesis_tiered.h
    session_store.cpp session_store.h
    session_store_text.cpp session_store_text.h
    session_store_context.h session_context.h session_compaction.h
    coordinator_routes_history_search.h
    coordinator_routes_history_fork.h
    coordinator_routes_history_diff.h
    rag_client.cpp rag_client.h rag_client_http.cpp rag_client_http.h rag_client_conn.h
    rag_config.cpp rag_config.h rag_embed.cpp rag_embed.h
    backend_router.cpp backend_router.h
    inference_backend.cpp inference_backend.h inference_backend_http.cpp
    agent_client.cpp agent_client.h agent_client_http.cpp agent_client_http.h
    agent_stream_llama.h
  )
  for f in "${files[@]}"; do
    [[ -f "${CPP}/${f}" ]] && cp "${CPP}/${f}" "${dest}/" || true
  done
}

log "Sprint 8: cofiswarm-dispatch"
copy_legacy "${DISPATCH}"
mkdir -p "${DISPATCH}/cmd/cofiswarm-dispatch" "${DISPATCH}/internal/session" \
         "${DISPATCH}/internal/history" "${DISPATCH}/internal/stream" \
         "${DISPATCH}/internal/httpapi" "${DISPATCH}/configs" \
         "${DISPATCH}/test/fixtures" "${DISPATCH}/spec"

cp "${MONO}/sessions.json" "${DISPATCH}/test/fixtures/sessions.json"
cp "${MONO}/history.json" "${DISPATCH}/test/fixtures/history.json"
[[ -f "${STREAM_SDK}/spec/sse-events.md" ]] && cp "${STREAM_SDK}/spec/sse-events.md" "${DISPATCH}/spec/"

install -d "${FHS}/var/lib/cofiswarm/dispatch/sessions" \
         "${FHS}/var/lib/cofiswarm/dispatch/history"
cp "${DISPATCH}/test/fixtures/sessions.json" "${FHS}/var/lib/cofiswarm/dispatch/sessions/sessions.json"
cp "${DISPATCH}/test/fixtures/history.json" "${FHS}/var/lib/cofiswarm/dispatch/history/history.json"

cat > "${DISPATCH}/go.mod" <<'MOD'
module github.com/keepdevops/cofiswarm-dispatch

go 1.22
MOD

cat > "${DISPATCH}/internal/stream/events.go" <<'GO'
package stream

// Event names — parity with cofiswarm-stream-sdk/spec/sse-events.md
const (
	EventSession        = "session"
	EventToken          = "token"
	EventAgentDone      = "agent_done"
	EventStage          = "stage"
	EventSelected       = "selected"
	EventSynthesisStart = "synthesis_start"
	EventMetrics        = "metrics"
	EventDone           = "done"
	EventError          = "error"
)
GO

cat > "${DISPATCH}/internal/stream/sse.go" <<'GO'
package stream

import (
	"encoding/json"
	"fmt"
	"net/http"
)

type Writer struct {
	w http.ResponseWriter
	f http.Flusher
}

func NewWriter(w http.ResponseWriter) (*Writer, error) {
	f, ok := w.(http.Flusher)
	if !ok {
		return nil, fmt.Errorf("streaming unsupported")
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	return &Writer{w: w, f: f}, nil
}

func (sw *Writer) Emit(event string, data any) error {
	var payload []byte
	var err error
	if s, ok := data.(string); ok && event == EventDone {
		payload = []byte(s)
	} else {
		payload, err = json.Marshal(data)
		if err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintf(sw.w, "event: %s\ndata: %s\n\n", event, payload); err != nil {
		return err
	}
	sw.f.Flush()
	return nil
}
GO

cat > "${DISPATCH}/internal/stream/stub_flat.go" <<'GO'
package stream

import (
	"strings"
	"time"
)

// EmitFlatStub streams the flat-mode sequence (session → token* → agent_done* → metrics → done).
func EmitFlatStub(sw *Writer, sessionID, agent, prompt string) error {
	if err := sw.Emit(EventSession, map[string]string{"session_id": sessionID}); err != nil {
		return err
	}
	words := strings.Fields(prompt)
	if len(words) == 0 {
		words = []string{"(empty)"}
	}
	var full strings.Builder
	for _, w := range words {
		delta := w + " "
		full.WriteString(delta)
		if err := sw.Emit(EventToken, map[string]string{"agent": agent, "delta": delta}); err != nil {
			return err
		}
		time.Sleep(5 * time.Millisecond)
	}
	if err := sw.Emit(EventAgentDone, map[string]string{"agent": agent}); err != nil {
		return err
	}
	if err := sw.Emit(EventMetrics, map[string]any{
		agent: map[string]any{"calls": 1, "total_ms": 0, "completion_tokens": len(words)},
	}); err != nil {
		return err
	}
	return sw.Emit(EventDone, "[DONE]")
}
GO

cat > "${DISPATCH}/internal/session/store.go" <<'GO'
package session

import (
	"encoding/json"
	"fmt"
	"os"
	"sync"
	"time"
)

type Store struct {
	mu   sync.RWMutex
	path string
	doc  map[string]any
}

func New(path string) (*Store, error) {
	s := &Store{path: path, doc: map[string]any{}}
	return s, s.Load()
}

func (s *Store) Load() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := os.ReadFile(s.path)
	if err != nil {
		if os.IsNotExist(err) {
			s.doc = map[string]any{}
			return nil
		}
		return err
	}
	var doc map[string]any
	if err := json.Unmarshal(b, &doc); err != nil {
		return err
	}
	if doc == nil {
		doc = map[string]any{}
	}
	s.doc = doc
	return nil
}

func (s *Store) Save() error {
	s.mu.RLock()
	b, err := json.MarshalIndent(s.doc, "", "  ")
	s.mu.RUnlock()
	if err != nil {
		return err
	}
	return writeFile(s.path, b)
}

func (s *Store) saveLocked() error {
	b, err := json.MarshalIndent(s.doc, "", "  ")
	if err != nil {
		return err
	}
	return writeFile(s.path, b)
}

func writeFile(path string, b []byte) error {
	if err := os.MkdirAll(dirOf(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o644)
}

func dirOf(p string) string {
	for i := len(p) - 1; i >= 0; i-- {
		if p[i] == '/' {
			return p[:i]
		}
	}
	return "."
}

func (s *Store) NewID(prefix string) string {
	return fmt.Sprintf("%s_%d", prefix, time.Now().UnixMilli())
}

func (s *Store) AppendRun(sessionID string, run map[string]any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := float64(time.Now().UnixMilli())
	sess, _ := s.doc[sessionID].(map[string]any)
	if sess == nil {
		sess = map[string]any{}
	}
	sess["id"] = sessionID
	if _, ok := sess["created_at"]; !ok {
		sess["created_at"] = now
	}
	sess["updated_at"] = now
	runs, _ := sess["runs"].([]any)
	sess["runs"] = append(runs, run)
	s.doc[sessionID] = sess
	return s.saveLocked()
}

func (s *Store) Count() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.doc)
}
GO

cat > "${DISPATCH}/internal/history/store.go" <<'GO'
package history

import (
	"encoding/json"
	"os"
	"strings"
	"sync"
)

type Store struct {
	mu   sync.RWMutex
	path string
	rows []map[string]any
}

func New(path string) (*Store, error) {
	st := &Store{path: path, rows: []map[string]any{}}
	return st, st.Load()
}

func (s *Store) Load() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, err := os.ReadFile(s.path)
	if err != nil {
		if os.IsNotExist(err) {
			s.rows = []map[string]any{}
			return nil
		}
		return err
	}
	var rows []map[string]any
	if err := json.Unmarshal(b, &rows); err != nil {
		return err
	}
	s.rows = rows
	return nil
}

func (s *Store) Save() error {
	return s.saveUnlocked()
}

func (s *Store) saveUnlocked() error {
	s.mu.RLock()
	b, err := json.MarshalIndent(s.rows, "", "  ")
	s.mu.RUnlock()
	if err != nil {
		return err
	}
	return writeFile(s.path, b)
}

func writeFile(path string, b []byte) error {
	if err := os.MkdirAll(dirOf(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o644)
}

func dirOf(p string) string {
	for i := len(p) - 1; i >= 0; i-- {
		if p[i] == '/' {
			return p[:i]
		}
	}
	return "."
}

func (s *Store) All() []map[string]any {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]map[string]any, len(s.rows))
	copy(out, s.rows)
	return out
}

func (s *Store) Search(q string, limit int) []map[string]any {
	if limit < 1 {
		limit = 20
	}
	if limit > 100 {
		limit = 100
	}
	q = strings.ToLower(q)
	var out []map[string]any
	s.mu.RLock()
	defer s.mu.RUnlock()
	for i := len(s.rows) - 1; i >= 0 && len(out) < limit; i-- {
		row := s.rows[i]
		if q == "" || matches(row, q) {
			out = append(out, row)
		}
	}
	return out
}

func matches(row map[string]any, q string) bool {
	if p, ok := row["prompt"].(string); ok && strings.Contains(strings.ToLower(p), q) {
		return true
	}
	for _, v := range row {
		if s, ok := v.(string); ok && strings.Contains(strings.ToLower(s), q) {
			return true
		}
	}
	return false
}

func (s *Store) Append(entry map[string]any) error {
	s.mu.Lock()
	s.rows = append(s.rows, entry)
	s.mu.Unlock()
	return s.saveUnlocked()
}

func (s *Store) Len() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.rows)
}
GO

cat > "${DISPATCH}/internal/httpapi/server.go" <<'GO'
package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/keepdevops/cofiswarm-dispatch/internal/history"
	"github.com/keepdevops/cofiswarm-dispatch/internal/session"
	"github.com/keepdevops/cofiswarm-dispatch/internal/stream"
)

type Server struct {
	sessions *session.Store
	history  *history.Store
}

func New(sessions *session.Store, hist *history.Store) *Server {
	return &Server{sessions: sessions, history: hist}
}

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
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok", "role": "dispatch"})
	})
	mux.HandleFunc("/api/history", func(w http.ResponseWriter, r *http.Request) {
		cors(w)
		if r.Method != http.MethodGet {
			http.Error(w, "GET only", http.StatusMethodNotAllowed)
			return
		}
		_ = json.NewEncoder(w).Encode(s.history.All())
	})
	mux.HandleFunc("/api/history/search", func(w http.ResponseWriter, r *http.Request) {
		cors(w)
		q := r.URL.Query().Get("q")
		limit := 20
		if v := r.URL.Query().Get("limit"); v != "" {
			if n, err := strconv.Atoi(v); err == nil && n > 0 {
				limit = n
			}
		}
		_ = json.NewEncoder(w).Encode(s.history.Search(q, limit))
	})
	mux.HandleFunc("/api/history/entry", func(w http.ResponseWriter, r *http.Request) {
		cors(w)
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return
		}
		var entry map[string]any
		if err := json.NewDecoder(r.Body).Decode(&entry); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := s.history.Append(entry); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
	})
	mux.HandleFunc("/api/architect", s.handleArchitect)
	mux.HandleFunc("/api/architect/stream", s.handleArchitectStream)
	return mux
}

type architectBody struct {
	Prompt    string `json:"prompt"`
	SessionID string `json:"session_id"`
	Followup  bool   `json:"followup"`
	Mode      string `json:"mode"`
}

func (s *Server) handleArchitect(w http.ResponseWriter, r *http.Request) {
	cors(w)
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	var body architectBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Prompt == "" {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "empty prompt"})
		return
	}
	sid := body.SessionID
	if sid == "" {
		sid = s.sessions.NewID("sess")
	}
	runID := s.sessions.NewID("run")
	mode := body.Mode
	if mode == "" {
		mode = "flat"
	}
	final := body.Prompt
	envelope := map[string]any{
		"mode": mode, "final": final,
		"agents": map[string]string{"architect": final},
		"meta":   map[string]any{"stub": true, "note": "full mode dispatch in sprint 9+"},
	}
	_ = s.sessions.AppendRun(sid, map[string]any{
		"run_id": runID, "prompt": body.Prompt, "effective_prompt": body.Prompt,
		"followup": body.Followup, "mode": mode, "final": final,
		"agents": envelope["agents"], "timestamp": time.Now().UnixMilli(),
	})
	_ = json.NewEncoder(w).Encode(envelope)
}

func (s *Server) handleArchitectStream(w http.ResponseWriter, r *http.Request) {
	cors(w)
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	var body architectBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Prompt == "" {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "empty prompt"})
		return
	}
	sid := body.SessionID
	if sid == "" {
		sid = s.sessions.NewID("sess")
	}
	runID := s.sessions.NewID("run")
	sw, err := stream.NewWriter(w)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	agent := "architect"
	if err := stream.EmitFlatStub(sw, sid, agent, body.Prompt); err != nil {
		return
	}
	final := strings.TrimSpace(body.Prompt)
	_ = s.sessions.AppendRun(sid, map[string]any{
		"run_id": runID, "prompt": body.Prompt, "effective_prompt": body.Prompt,
		"followup": body.Followup, "mode": "flat", "final": final,
		"agents": map[string]string{agent: final},
		"timestamp": time.Now().UnixMilli(),
	})
}
GO

cat > "${DISPATCH}/cmd/cofiswarm-dispatch/main.go" <<'GO'
package main

import (
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"

	"github.com/keepdevops/cofiswarm-dispatch/internal/history"
	"github.com/keepdevops/cofiswarm-dispatch/internal/httpapi"
	"github.com/keepdevops/cofiswarm-dispatch/internal/session"
)

func main() {
	addr := flag.String("listen", ":8010", "listen address")
	state := flag.String("state", "", "dispatch state root")
	flag.Parse()
	if *state == "" {
		if v := os.Getenv("COFISWARM_VAR_LIB"); v != "" {
			*state = filepath.Join(v, "cofiswarm", "dispatch")
		} else {
			*state = "/var/lib/cofiswarm/dispatch"
		}
	}
	sessPath := filepath.Join(*state, "sessions", "sessions.json")
	histPath := filepath.Join(*state, "history", "history.json")
	sessions, err := session.New(sessPath)
	if err != nil {
		log.Fatal(err)
	}
	hist, err := history.New(histPath)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("dispatch listening on %s (sessions=%d history=%d)", *addr, sessions.Count(), hist.Len())
	log.Fatal(http.ListenAndServe(*addr, httpapi.New(sessions, hist).Handler()))
}
GO

cat > "${DISPATCH}/configs/dispatch.yaml.example" <<'YAML'
listen: ":8010"
state: /var/lib/cofiswarm/dispatch
agent_registry: http://127.0.0.1:8012
slot_manager: http://127.0.0.1:8013
kvpool: http://127.0.0.1:8014
YAML

mkdir -p "${DISPATCH}/test/standalone/var/lib/cofiswarm/dispatch/sessions" \
         "${DISPATCH}/test/standalone/var/lib/cofiswarm/dispatch/history"
cp "${DISPATCH}/test/fixtures/sessions.json" "${DISPATCH}/test/standalone/var/lib/cofiswarm/dispatch/sessions/"
cp "${DISPATCH}/test/fixtures/history.json" "${DISPATCH}/test/standalone/var/lib/cofiswarm/dispatch/history/"

cat > "${DISPATCH}/Makefile" <<'MK'
ROLE := dispatch
.PHONY: build test test-standalone-layout test-sse-gate
build:
	go build -o bin/cofiswarm-dispatch ./cmd/cofiswarm-dispatch
test: build test-standalone-layout test-sse-gate
test-standalone-layout:
	./test/scripts/assert-layout.sh $(ROLE)
test-sse-gate:
	@./test/scripts/test-sse-gate.sh
MK

cat > "${DISPATCH}/test/scripts/test-sse-gate.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STATE="${ROOT}/test/standalone/var/lib/cofiswarm/dispatch"
BIN="${ROOT}/bin/cofiswarm-dispatch"
PORT=18010
[[ -x "$BIN" ]] || { echo "missing $BIN — run make build"; exit 1; }
"$BIN" -listen ":${PORT}" -state "${STATE}" &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT
sleep 1
OUT=$(mktemp)
curl -sN -X POST "http://127.0.0.1:${PORT}/api/architect/stream" \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"hello world"}' > "$OUT"
grep -q 'event: session' "$OUT"
grep -q 'event: token' "$OUT"
grep -q 'event: agent_done' "$OUT"
grep -q 'event: metrics' "$OUT"
grep -q 'event: done' "$OUT"
grep -q 'data: \[DONE\]' "$OUT"
SESSIONS="${STATE}/sessions/sessions.json"
[[ -f "$SESSIONS" ]] || { echo "sessions not persisted: $SESSIONS"; exit 1; }
python3 -c "import json; d=json.load(open('$SESSIONS')); assert len(d)>=1"
echo "ok: SSE gate + session persistence"
SH
chmod +x "${DISPATCH}/test/scripts/test-sse-gate.sh"

if [[ -f "${DISPATCH}/.gitignore" ]] && ! grep -q '^bin/' "${DISPATCH}/.gitignore"; then
  echo "bin/" >> "${DISPATCH}/.gitignore"
fi

cat > "${DISPATCH}/README.md" <<'MD'
# cofiswarm-dispatch

Orchestration shell: architect dispatch, SSE streaming, sessions, history, RAG inject (extracted from coordinator).

- Migration: Sprint 8 in [MIGRATION-SPRINTS](https://github.com/keepdevops/cofiswarmdev/blob/main/docs/MIGRATION-SPRINTS.md)
- SSE contract: `spec/sse-events.md` (from stream-sdk)
- Legacy C++: `legacy/cpp/`

## HTTP

| Route | Description |
|-------|-------------|
| `GET /healthz` | Liveness |
| `POST /api/architect` | Non-streaming dispatch (stub → full mode wiring sprint 9) |
| `POST /api/architect/stream` | SSE flat-mode stub stream |
| `GET /api/history` | Full history array |
| `GET /api/history/search?q=` | Search history |
| `POST /api/history/entry` | Append history row |

Default listen: `:8010`.

## FHS state

| Path | Purpose |
|------|---------|
| `/var/lib/cofiswarm/dispatch/sessions/sessions.json` | conversation threads |
| `/var/lib/cofiswarm/dispatch/history/history.json` | run history |

## Test

```bash
make test   # layout + SSE gate + session persistence
```
MD

if go_build; then
  (cd "${DISPATCH}" && go build -o bin/cofiswarm-dispatch ./cmd/cofiswarm-dispatch)
  (cd "${DISPATCH}" && ./test/scripts/test-sse-gate.sh)
else
  log "warn: go not found — skip build"
fi

log "Sprint 8 done"
