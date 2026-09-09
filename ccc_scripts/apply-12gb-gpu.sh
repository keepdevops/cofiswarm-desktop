#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/swarm-config-12gb.json"
DST="$ROOT/swarm-config-12gb-gpu.json"
ACTIVE="$ROOT/swarm-config.json"
PUBLIC="$ROOT/ccc_ui/public/swarm-config.json"

test -s "$SRC" || { echo "missing $SRC"; exit 1; }

python3 - "$SRC" "$DST" <<'PY'
import json, sys
src, dst = sys.argv[1], sys.argv[2]
d = json.load(open(src))
ports = set()
for a in d.get("agents", []):
    a["gpu_layers"] = 99
    a["read_timeout_secs"] = 60
    ports.add(a.get("port"))
    print(f"{a.get('name','?'):12} port={a.get('port')}  {str(a.get('model','')).rsplit('/',1)[-1]}")
print("ports", sorted(p for p in ports if p is not None))
json.dump(d, open(dst, "w"), indent=2)
print("wrote", dst)
PY

cp "$DST" "$ACTIVE"
mkdir -p "$(dirname "$PUBLIC")"
cp "$DST" "$PUBLIC"
echo "active: $ACTIVE"
echo "public: $PUBLIC"
