#!/usr/bin/env bash
# Sprint 3: ui, gateway, stream-sdk
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"

log() { printf '==> %s\n' "$*"; }

# --- UI ---
UI="${REPOS}/cofiswarm-ui"
log "Sprint 3: cofiswarm-ui"
rm -rf "${UI}/src" "${UI}/public"
cp -R "${MONO}/src" "${UI}/src"
cp -R "${MONO}/public" "${UI}/public"
cp "${MONO}/package-lock.json" "${UI}/"
cp "${MONO}/scripts/ensure-react-scripts-patch.mjs" "${UI}/scripts/"
cp "${MONO}/scripts/ui-postinstall.mjs" "${UI}/scripts/postinstall.mjs"
[[ -d "${MONO}/patches" ]] && cp -R "${MONO}/patches" "${UI}/patches"

python3 - <<'PY' "${MONO}/package.json" "${UI}/package.json"
import json, sys
src, dst = sys.argv[1], sys.argv[2]
pkg = json.load(open(src))
pkg["name"] = "@keepdevops/cofiswarm-ui"
pkg["description"] = "Cofiswarm Brew UI (React)"
pkg["repository"] = {"type": "git", "url": "git+https://github.com/keepdevops/cofiswarm-ui.git"}
for k in ("bin", "files", "prepack", "prepublishOnly", "os", "cpu"):
    pkg.pop(k, None)
scripts = pkg.get("scripts", {})
for k in ("build:bin", "stage:dist"):
    scripts.pop(k, None)
scripts["postinstall"] = "(patch-package || true) && node scripts/postinstall.mjs"
pkg["scripts"] = scripts
json.dump(pkg, open(dst, "w"), indent=2)
print("wrote", dst)
PY

cp "${MONO}/production/Dockerfile" "${UI}/deploy/Dockerfile"
cat > "${UI}/deploy/nginx.conf" <<'NGINX'
server {
  listen 3000;
  root /usr/share/nginx/html;
  location / { try_files $uri /index.html; }
  location /api/ {
    proxy_pass http://cofiswarm-gateway:3002;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
  }
}
NGINX

mkdir -p "${UI}/test/standalone/etc/cofiswarm/ui"
cp "${UI}/deploy/nginx.conf" "${UI}/test/standalone/etc/cofiswarm/ui/nginx.conf.example"

# --- Gateway ---
GW="${REPOS}/cofiswarm-gateway"
log "Sprint 3: cofiswarm-gateway"
mkdir -p "${GW}/spec"
cp "${MONO}/production/nginx.conf" "${GW}/deploy/nginx.conf"
cp "${MONO}/yyyyy/cpp_core/src/proxy_routes.cpp" "${GW}/spec/proxy_routes.cpp.reference"
cp "${MONO}/yyyyy/cpp_core/src/proxy_routes_system.cpp" "${GW}/spec/proxy_routes_system.cpp.reference"

cat > "${GW}/spec/upstream-routes.md" <<'MD'
# Gateway upstream routes

| Path | Upstream | Notes |
|------|----------|-------|
| `/` | cofiswarm-ui:3000 | static + SPA |
| `/api/*` | cofiswarm-dispatch:8010 | was coordinator :8000 |
| `/api/configure` | cofiswarm-launcher | migrate from proxy |
| `/v1/*` | infer / adapter-openai-compat | optional OpenCode clients |

Legacy reference: `spec/proxy_routes.cpp.reference`
MD

cat > "${GW}/spec/system-routes.md" <<'MD'
# System / health routes

| Path | Handler |
|------|---------|
| `GET /healthz` | gateway |
| `GET /api/health` | dispatch |
| `GET /api/pressure` | slot-manager (future) |

Legacy: `spec/proxy_routes_system.cpp.reference`
MD

cat > "${GW}/deploy/Dockerfile" <<'DOCKER'
FROM nginx:1.27-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 3002
DOCKER

mkdir -p "${GW}/test/standalone/etc/cofiswarm/gateway"
cp "${GW}/deploy/nginx.conf" "${GW}/test/standalone/etc/cofiswarm/gateway/nginx.conf"

# --- Stream SDK ---
SDK="${REPOS}/cofiswarm-stream-sdk"
log "Sprint 3: cofiswarm-stream-sdk"
mkdir -p "${SDK}/spec" "${SDK}/typescript" "${SDK}/go" "${SDK}/fixtures"

awk '/^## 4\. Streaming dispatch/,/^## 5\./{if(/^## 5\./) exit; print}' \
  "${MONO}/docs/CAPABILITIES.md" > "${SDK}/spec/sse-events.md"

cp "${MONO}/src/layouts/brewlate.streaming.test.js" "${SDK}/fixtures/stream-expectations.test.js.reference"
cp "${MONO}/src/api/streamApi.js" "${SDK}/fixtures/streamApi.js.reference" 2>/dev/null || true

cat > "${SDK}/typescript/events.ts" <<'TS'
/** Cofiswarm SSE event types — see spec/sse-events.md */
export type SseEventType =
  | 'session'
  | 'token'
  | 'agent_done'
  | 'stage'
  | 'selected'
  | 'synthesis_start'
  | 'metrics'
  | 'done'
  | 'error';

export interface SseEvent<T = unknown> {
  event: SseEventType;
  data: T;
}

export interface SessionEventData {
  session_id: string;
}

export interface TokenEventData {
  agent?: string;
  text: string;
}

export interface AgentDoneEventData {
  agent: string;
  text?: string;
}

export interface MetricsEventData {
  meta?: Record<string, unknown>;
}

export interface DoneEventData {
  mode: string;
  final?: string | null;
}
TS

cat > "${SDK}/go/events.go" <<'GO'
package streamsdk

// SSE event type constants — see spec/sse-events.md
const (
	EventSession         = "session"
	EventToken           = "token"
	EventAgentDone       = "agent_done"
	EventStage           = "stage"
	EventSelected        = "selected"
	EventSynthesisStart  = "synthesis_start"
	EventMetrics         = "metrics"
	EventDone            = "done"
	EventError           = "error"
)

type SessionData struct {
	SessionID string `json:"session_id"`
}

type TokenData struct {
	Agent string `json:"agent,omitempty"`
	Text  string `json:"text"`
}

type AgentDoneData struct {
	Agent string `json:"agent"`
	Text  string `json:"text,omitempty"`
}
GO

cat > "${SDK}/package.json" <<'JSON'
{
  "name": "@keepdevops/cofiswarm-stream-sdk",
  "version": "0.1.0",
  "private": true,
  "types": "typescript/events.ts",
  "files": ["spec/", "typescript/", "fixtures/"]
}
JSON

mkdir -p "${SDK}/test/standalone/etc/cofiswarm/stream-sdk"
cp "${SDK}/spec/sse-events.md" "${SDK}/test/standalone/etc/cofiswarm/stream-sdk/sse-events.md"

log "Sprint 3 file migration complete"
