# Backend Routing (Option 4 — Cycle 1)

Pluggable inference backends and an opt-in smart router for sequential modes on Apple Silicon.

## Backends

| ID | C++ name | Transport |
|----|----------|-----------|
| `llama_metal` | `BackendId::LlamaMetal` | HTTP → `llama-server` (Metal GPU layers) |
| `python_mlx` | `BackendId::PythonMlx` | HTTP → `mlx_lm.server` |

Implementation: `COMPUTE/cpp/yyyyy/cpp_core/src/inference_backend.{h,cpp}`

## Router

- **Default:** off — behavior identical to pre-routing (engine field only).
- **Enable:** `MATRIX_BACKEND_ROUTING=1` or `coordinator.backend_routing.enabled: true`
- **Scope:** pipeline, cascade, router modes only (flat broadcast unchanged).
- **Priority bias:** `LLAMA_METAL_PRIORITY=high` or `coordinator.backend_routing.llama_metal_priority`

Per-agent override in swarm-config:

```json
{
  "name": "programmer",
  "engine": "llama",
  "inference_backend": "auto"
}
```

Values: `auto`, `llama_metal`, `python_mlx`, or omit for legacy.

## Observability

- Dispatch envelope: `meta.routing.<agent>.{backend, reason, fallback}`
- MetricsStrip shows backend id per agent row (tooltip = reason)
- `brewctl agents` — lists configured `inference_backend` from coordinator

## Tests

```bash
npm run build:bin
# Tests are local-only: run these from a checkout that has TESTS/.
bash TESTS/compute/cpp/run.sh        # builds and runs every compute C++ test, routing included
python3 -m pytest TESTS/compute/python/test_orchestrate_backend.py -q
```
