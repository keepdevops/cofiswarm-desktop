# Sprint 14 — Cutover complete

> **Superseded (2026-10-02).** This repo (Cofiswarm Desktop) no longer delegates to
> `cofiswarm-deploy`; the Go lineage (Cofiswarm Server) is a separate product with no
> runtime link. Kept as history only — do not reconnect.

## Checklist

- [x] `bin/matrix.mjs` → `cofiswarm-deploy` `stack-up` / `stack-down`
- [x] Sessions/history canonical under `~/cofiswarm/fhs/var/lib/cofiswarm/dispatch/`
- [x] `cofiswarm-coordinator` + `cofiswarm-proxy` archived
- [x] `repos.json` pins compatible SHAs
- [x] Tags: monorepo `v3.0.0-bridge`, deploy `v1.0.0` → **`v1.1.0` device release** (Sprint 41: `./scripts/tag-release.sh`)

See [MIGRATION-SIGNOFF.md](./MIGRATION-SIGNOFF.md) · [DEVICE-RELEASE-SIGNOFF.md](./DEVICE-RELEASE-SIGNOFF.md).

## UI (Sprint 14)

`compose/stack.yml` builds `cofiswarm-ui` (React) on `:3000`; nginx proxies `/api/` → dispatch `:8010`.

```bash
make ui-build   # first time / after UI changes
make up
open http://127.0.0.1:3000
```


```bash
matrix up              # FHS stack (Go control plane + compose)
matrix down
matrix --legacy        # old C++ proxy + coordinator
brewctl launch         # still available; prefer matrix up
```

## Releases

| Artifact | Tag |
|----------|-----|
| cofiswarmdev monorepo | `v3.0.0-bridge` |
| cofiswarm-deploy | `v1.0.0` |
