# Post-migration Sprint 37 — observability ops bootstrap

**After migration sign-off (v1.1.0).** Observer plugins on FHS + Grafana ops dashboard layout.

| Gate | Scope |
|------|-------|
| `test-observer-ops-gate` | FHS plugins, `:8016` health/plugins/metrics |
| `test-grafana-layout-gate` | `cofiswarm-ops.json` + provisioning |
| `test-observability-gate` | both |

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make render-config && make up
make test-observability-gate
```

Optional Grafana: see `cofiswarm-grafana/README.md` (`:3030`).
