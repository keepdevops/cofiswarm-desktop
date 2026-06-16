# Post-migration Sprint 34 — gateway cleanup & ops gate

**After Sprint 33.** Deprecates legacy proxy `:3002`; canonical edge is UI nginx `:3000` → dispatch `:8010`.

| Change | Repo |
|--------|------|
| `gateway_legacy_proxy: 3002` in well-known ports | cofiswarm-common |
| Gateway nginx → dispatch `:8010` + `DEPRECATED.md` | cofiswarm-gateway |
| `test-gateway-cleanup-gate` static audit | cofiswarm-deploy |
| `test-ui-ops-gate` = cleanup + API + stream | cofiswarm-deploy |

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make test-gateway-cleanup-gate   # static only
make test-ui-ops-gate            # full stack smoke
```
