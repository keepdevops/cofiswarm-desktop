# Post-migration Sprint 35 — stack ops hardening

**After Sprint 34.** Full control-plane health probes + launchd validation.

| Gate | Scope |
|------|-------|
| `test-launchd-gate` | plist template lint (static) |
| `test-stack-health-gate` | dispatch, modes, observer, rag, UI :3000 |
| `test-migration-ops-gate` | launchd + stack-health + ui-ops |

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make up
make test-migration-ops-gate
make install-launchd   # optional: stack at login
```

LaunchAgent now runs `make up` (compose UI + host stack-up).
