#!/usr/bin/env bash
# Sprint 5: infer-llama, infer-mlx, backend-sdk, backend-llama, backend-mlx
set -euo pipefail

MONO="${MONOREPO:-$HOME/cofiswarmdev}"
REPOS="${COFISWARM_REPOS:-$HOME/cofiswarm/repos}"
FHS="${COFISWARM_FHS:-$HOME/cofiswarm/fhs}"
SWARM="${FHS}/etc/cofiswarm/config/swarm-config.json"
[[ -f "$SWARM" ]] || SWARM="${MONO}/swarm-config.json"

log() { printf '==> %s\n' "$*"; }

# --- infer-llama ---
LLAMA="${REPOS}/cofiswarm-infer-llama"
log "Sprint 5: cofiswarm-infer-llama"
mkdir -p "${LLAMA}/profiles" "${LLAMA}/deploy" "${LLAMA}/scripts" "${LLAMA}/spec"
cp "${MONO}/scripts/llama.sh" "${LLAMA}/scripts/"
cp "${MONO}/yyyyy/cpp_core/src/proxy_configure_spawn_args.h" "${LLAMA}/spec/spawn_args.h.reference"
cp "${MONO}/docker/Dockerfile.metal" "${LLAMA}/deploy/Dockerfile" 2>/dev/null || true

cat > "${LLAMA}/configs/infer-llama.env.example" <<'ENV'
COFISWARM_INFER_ENDPOINT_ID=coder7b
COFISWARM_INFER_HOST=0.0.0.0
COFISWARM_INFER_PORT=8080
COFISWARM_INFER_MODEL_PATH=/var/lib/cofiswarm/models/llama/medium/qwen2.5-coder-7b-instruct-q4_k_m.gguf
COFISWARM_INFER_PARALLEL=4
COFISWARM_INFER_CTX_CAP=6144
COFISWARM_INFER_GPU_LAYERS=99
COFISWARM_INFER_FLASH_ATTN=1
MATRIX_LLAMA_SERVER=/Users/Shared/llama/llama.cpp-master/build/bin/llama-server
MATRIX_SLOTS_DIR=/var/lib/cofiswarm/infer-llama/slots
ENV

cat > "${LLAMA}/deploy/entrypoint.sh" <<'SCRIPT'
#!/usr/bin/env bash
set -euo pipefail
: "${COFISWARM_INFER_MODEL_PATH:?}"
: "${MATRIX_LLAMA_SERVER:?}"
HOST="${COFISWARM_INFER_HOST:-0.0.0.0}"
PORT="${COFISWARM_INFER_PORT:-8080}"
PARALLEL="${COFISWARM_INFER_PARALLEL:-1}"
CTX_CAP="${COFISWARM_INFER_CTX_CAP:-8192}"
CONTEXT="${COFISWARM_INFER_CONTEXT:-1024}"
GPU="${COFISWARM_INFER_GPU_LAYERS:-99}"
SLOTS_DIR="${MATRIX_SLOTS_DIR:-/tmp/cofiswarm-slots}"
mkdir -p "$SLOTS_DIR"
CTX=$(( CONTEXT * PARALLEL ))
if (( CTX > CTX_CAP )); then CTX=$CTX_CAP; fi
ARGS=(-m "$COFISWARM_INFER_MODEL_PATH" -c "$CTX" --host "$HOST" --port "$PORT"
  --n-gpu-layers "$GPU" --parallel "$PARALLEL" --metrics
  --slot-save-path "$SLOTS_DIR" --fit off)
if [[ "${COFISWARM_INFER_FLASH_ATTN:-0}" == "1" ]]; then
  ARGS+=(--flash-attn on --cache-type-k q8_0 --cache-type-v q8_0)
fi
exec "$MATRIX_LLAMA_SERVER" "${ARGS[@]}" "$@"
SCRIPT
chmod +x "${LLAMA}/deploy/entrypoint.sh"

python3 - "$SWARM" "${LLAMA}/profiles" <<'PY'
import json, sys, pathlib
swarm, out = sys.argv[1], pathlib.Path(sys.argv[2])
agents = json.load(open(swarm))["agents"]
groups = {}
for a in agents:
    if a.get("engine") != "llama":
        continue
    g = a.get("server_group") or "default"
    groups.setdefault(g, []).append(a)
for g, items in groups.items():
    a = items[0]
    parallel = len(items)
    ctx_cap = a.get("ctx_cap", 8192)
    context = a.get("context", 1024)
    model = a.get("model", "")
    port = a.get("port", 8080)
    extra = a.get("extra_args", [])
    flash = a.get("flash_attn", False)
    gpu = a.get("gpu_layers", 99)
    lines = [
        f"COFISWARM_INFER_ENDPOINT_ID={g}",
        f"COFISWARM_INFER_PORT=8080",
        f"COFISWARM_INFER_MODEL_PATH={model}",
        f"COFISWARM_INFER_PARALLEL={parallel}",
        f"COFISWARM_INFER_CTX_CAP={ctx_cap}",
        f"COFISWARM_INFER_CONTEXT={context}",
        f"COFISWARM_INFER_GPU_LAYERS={gpu}",
        f"COFISWARM_INFER_FLASH_ATTN={1 if flash else 0}",
        f"LEGACY_PORT={port}",
        f"LEGACY_AGENT_COUNT={parallel}",
    ]
    if extra:
        lines.append(f"COFISWARM_INFER_EXTRA_ARGS={' '.join(extra)}")
    (out / f"{g}.env").write_text("\n".join(lines) + "\n")
    print("profile", g, "parallel=", parallel)
PY

# --- infer-mlx ---
MLX="${REPOS}/cofiswarm-infer-mlx"
log "Sprint 5: cofiswarm-infer-mlx"
mkdir -p "${MLX}/src/mlx_server" "${MLX}/spec" "${MLX}/scripts"
for f in mlx_embed.cpp mlx_embed.h mlx_embed_generate.cpp mlx_embed_generate.h \
         mlx_session_store.cpp mlx_session_store.h model_registry_prompt_cache_codegen.cpp; do
  [[ -f "${MONO}/yyyyy/cpp_core/src/$f" ]] && cp "${MONO}/yyyyy/cpp_core/src/$f" "${MLX}/src/" || true
done
cp "${MONO}/scripts/build_mlx_embed.sh" "${MLX}/scripts/build.sh" 2>/dev/null || true
cp "${MONO}/scripts/mlx-conversion.sh" "${MLX}/scripts/"
cp -R "${MONO}/orchestration/mlx_coordinator/." "${MLX}/src/mlx_server/"
cp "${MONO}/docker/Dockerfile.metal" "${MLX}/deploy/Dockerfile" 2>/dev/null || true

cat > "${MLX}/configs/infer-mlx.env.example" <<'ENV'
COFISWARM_INFER_ENDPOINT_ID=mlx1b
COFISWARM_INFER_PORT=8080
COFISWARM_INFER_MODEL_PATH=/var/lib/cofiswarm/models/mlx/Llama-3.2-1B-Instruct-4bit
ENV

cat > "${MLX}/spec/session-bridge.md" <<'MD'
# MLX session bridge

`mlx_session_store` moves to **cofiswarm-dispatch** in Sprint 8.
Infer-mlx container is stateless HTTP only.
MD

python3 - "$SWARM" "${MLX}/profiles" <<'PY'
import json, sys, pathlib
swarm, out = sys.argv[1], pathlib.Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
for a in json.load(open(swarm))["agents"]:
    if a.get("engine") != "mlx":
        continue
    g = a.get("server_group", "mlx1b")
    (out / f"{g}.env").write_text("\n".join([
        f"COFISWARM_INFER_ENDPOINT_ID={g}",
        f"COFISWARM_INFER_PORT=8080",
        f"COFISWARM_INFER_MODEL_PATH={a.get('model','')}",
        f"LEGACY_PORT={a.get('port',8083)}",
    ]) + "\n")
    print("profile", g)
    break
PY

# --- backend-sdk ---
SDK="${REPOS}/cofiswarm-backend-sdk"
log "Sprint 5: cofiswarm-backend-sdk"
mkdir -p "${SDK}/src/cofiswarm_backend"
cp "${MONO}/backends/base.py" "${SDK}/src/cofiswarm_backend/"
cp "${MONO}/backends/__init__.py" "${SDK}/src/cofiswarm_backend/" 2>/dev/null || \
  echo 'from cofiswarm_backend.base import *' > "${SDK}/src/cofiswarm_backend/__init__.py"

cat > "${SDK}/pyproject.toml" <<'TOML'
[project]
name = "cofiswarm-backend-sdk"
version = "0.1.0"
requires-python = ">=3.11"
TOML

# --- backend-llama ---
BLL="${REPOS}/cofiswarm-backend-llama"
log "Sprint 5: cofiswarm-backend-llama"
mkdir -p "${BLL}/src/cofiswarm_backend_llama" "${BLL}/spec"
cp "${MONO}/yyyyy/cpp_core/src/inference_backend.h" "${BLL}/spec/"
cp "${MONO}/yyyyy/cpp_core/src/inference_backend_http.cpp" "${BLL}/spec/inference_backend_http.cpp.reference"
cp "${MONO}/yyyyy/cpp_core/src/agent_stream_llama.h" "${BLL}/spec/streaming.md"

cat > "${BLL}/src/cofiswarm_backend_llama/client.py" <<'PY'
"""HTTP client for llama-server OpenAI-compatible /v1/chat/completions."""
from __future__ import annotations

import json
import urllib.request
from dataclasses import dataclass
from typing import Any


@dataclass
class LlamaClient:
    host: str = "127.0.0.1"
    port: int = 8080
    timeout: int = 120

    @property
    def base_url(self) -> str:
        return f"http://{self.host}:{self.port}"

    def chat(self, system_prompt: str, prompt: str, max_tokens: int = 512) -> str:
        messages: list[dict[str, str]] = []
        if system_prompt:
            messages.append({"role": "system", "content": system_prompt})
        messages.append({"role": "user", "content": prompt})
        body: dict[str, Any] = {
            "messages": messages,
            "max_tokens": max_tokens,
            "cache_prompt": True,
            "stop": ["", "<|im_start|>", "<|eot_id|>"],
        }
        req = urllib.request.Request(
            f"{self.base_url}/v1/chat/completions",
            data=json.dumps(body).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            data = json.loads(resp.read())
        return data["choices"][0]["message"]["content"]

    def health(self) -> bool:
        try:
            with urllib.request.urlopen(f"{self.base_url}/health", timeout=5) as resp:
                return resp.status == 200
        except Exception:
            return False
PY

cat > "${BLL}/pyproject.toml" <<'TOML'
[project]
name = "cofiswarm-backend-llama"
version = "0.1.0"
requires-python = ">=3.11"
dependencies = ["cofiswarm-backend-sdk"]
TOML

# --- backend-mlx ---
BMX="${REPOS}/cofiswarm-backend-mlx"
log "Sprint 5: cofiswarm-backend-mlx"
mkdir -p "${BMX}/src/cofiswarm_backend_mlx"
cp "${MONO}/orchestration/mlx_coordinator/backend.py" "${BMX}/src/cofiswarm_backend_mlx/mlx_backend.py"
sed -i '' 's/from backends.base/from cofiswarm_backend/g' "${BMX}/src/cofiswarm_backend_mlx/mlx_backend.py" 2>/dev/null || \
sed -i 's/from backends.base/from cofiswarm_backend/g' "${BMX}/src/cofiswarm_backend_mlx/mlx_backend.py"

cat > "${BMX}/pyproject.toml" <<'TOML'
[project]
name = "cofiswarm-backend-mlx"
version = "0.1.0"
requires-python = ">=3.11"
dependencies = ["cofiswarm-backend-sdk", "aiohttp"]
TOML

# --- model symlinks on host FHS ---
log "Sprint 5: model symlinks"
mkdir -p "${FHS}/var/lib/cofiswarm/models"
if [[ -d /Users/Shared/llama/models ]]; then
  rm -rf "${FHS}/var/lib/cofiswarm/models/llama"
  ln -sfn /Users/Shared/llama/models "${FHS}/var/lib/cofiswarm/models/llama"
fi
if [[ -d /Users/Shared/llama/models/MLX ]]; then
  rm -rf "${FHS}/var/lib/cofiswarm/models/mlx"
  ln -sfn /Users/Shared/llama/models/MLX "${FHS}/var/lib/cofiswarm/models/mlx"
fi

# test standalone fixtures
mkdir -p "${LLAMA}/test/standalone/var/lib/cofiswarm/models/llama"
mkdir -p "${MLX}/test/standalone/var/lib/cofiswarm/models/mlx"
touch "${LLAMA}/test/standalone/var/lib/cofiswarm/models/llama/.gitkeep"
touch "${MLX}/test/standalone/var/lib/cofiswarm/models/mlx/.gitkeep"
cp "${LLAMA}/profiles/"*.env "${LLAMA}/test/standalone/etc/cofiswarm/infer-llama/" 2>/dev/null || \
  mkdir -p "${LLAMA}/test/standalone/etc/cofiswarm/infer-llama" && cp "${LLAMA}/profiles/"*.env "${LLAMA}/test/standalone/etc/cofiswarm/infer-llama/"
mkdir -p "${MLX}/test/standalone/etc/cofiswarm/infer-mlx"
cp "${MLX}/profiles/"*.env "${MLX}/test/standalone/etc/cofiswarm/infer-mlx/" 2>/dev/null || true

log "Sprint 5 complete"
ls "${LLAMA}/profiles/"
ls -la "${FHS}/var/lib/cofiswarm/models/" 2>/dev/null || true
