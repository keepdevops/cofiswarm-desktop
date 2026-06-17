# Post-migration Sprint 38 — Prometheus metrics export

**After Sprint 37.** Observer `:8016/metrics` aggregates slot-manager pressure as Prometheus text.

| Metric | Source |
|--------|--------|
| `cofiswarm_kv_pressure_usage` | slot-manager `/api/pressure` |
| `cofiswarm_endpoint_up` | pressure `ok` |
| `cofiswarm_slots_busy` | pressure `slots_busy` |

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make build-observer && make up
make test-prometheus-metrics-gate
make test-observability-gate
```

Optional Prometheus + Grafana:
```bash
docker compose -f compose/stack.yml -f compose/fragments/observability.yml up -d prometheus
# Grafana: cofiswarm-grafana/README.md + datasource :9090
```
