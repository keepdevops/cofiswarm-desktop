# Post-migration Sprint 32 — UI API gateway sign-off

**After SCALE-7.** Dev defaults use same-origin `/api` (UI nginx :3000 → dispatch :8010).

| Path | Backend |
|------|---------|
| `/api/*` | dispatch `:8010` |
| `/api/mlx/*` | dispatch compat |
| `/api/mlx/stream` | dispatch architect stream |
| `/api/modes`, `/api/agents` | agent-registry `:8012` |
| `/api/pressure` | slot-manager `:8013` |
| `/api/configure` | configure `:8017` |
| `/rag/*` | rag `:8001` |

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make ui-build && make up
make test-ui-api-gate
```

`npm start` uses `src/setupProxy.js` with the same route map.

**Override:** `REACT_APP_API_BASE` / `REACT_APP_MLX_API_BASE` for non-default hosts.
