# Post-migration Sprint 17 — orchestrate modes + SCALE-0 probe

- `cofiswarm-orchestrate`: `modes/` + `backends/` migrated (sidecar `:3003` starts)
- `make test-scale0-probe` — writes `~/cofiswarm/fhs/var/lib/cofiswarm/deploy/scale0-pressure.json`

```bash
make up
make test-scale0-probe
cd ~/cofiswarm/repos/cofiswarm-orchestrate && make test
```
