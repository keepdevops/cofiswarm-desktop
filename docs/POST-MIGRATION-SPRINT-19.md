# Post-migration Sprint 19 — SCALE-0 workload smoke

```bash
make up
make test-scale0-probe      # pressure → scale0-pressure.json
make test-scale0-workload   # P1 × 4 modes → scale0-workload.json
make test-scale0-full       # layout + probe + workload
```

Configure (UI) before expecting live KV `ok: true` on pressure probe.
