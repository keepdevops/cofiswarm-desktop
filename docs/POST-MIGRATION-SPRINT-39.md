# Post-migration Sprint 39 — observability sign-off

**After Sprint 38.** FHS-aware observer plugins + ZMQ bridge ops + full observability gate.

| Gate | Scope |
|------|-------|
| `test-zmq-bridge-gate` | `:5555` topics + publish |
| `test-observability-signoff-gate` | host metrics + zmq + Prometheus/Grafana |

`render-config` rewrites plugin paths to `~/cofiswarm/fhs/...`.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make render-config && make up
make test-observability-signoff-gate
make render-observability-signoff   # → docs/OBSERVABILITY-SIGNOFF.md
```
