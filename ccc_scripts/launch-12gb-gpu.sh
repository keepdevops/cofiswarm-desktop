#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ -z "${CONDA_DEFAULT_ENV:-}" ] || [ "$CONDA_DEFAULT_ENV" != "vllm-env" ]; then
  echo "Activate vllm-env first: conda activate vllm-env"
  exit 1
fi

./cofiswarm-3-down.sh
./apply-12gb-gpu.sh

python3 - <<'PY'
import json
p="../swarm-config.json"
d=json.load(open(p))
bad=[]
for a in d.get("agents", []):
    m=str(a.get("model",""))
    gl=a.get("gpu_layers")
    if a.get("gpu_layers") != 99:
        bad.append(f"{a.get('name')} gpu_layers={gl}")
    if "14B" in m or "Qwen2.5-Coder-7B" in m or "DeepSeek" in m:
        bad.append(f"{a.get('name')} heavy model {m}")
if bad:
    raise SystemExit("refusing to launch:\n  " + "\n  ".join(bad))
print("roster ok:", len(d.get("agents", [])), "agents")
PY

exec ./cofiswarm-2-launch.sh
