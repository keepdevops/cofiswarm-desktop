# Post-migration Sprint 48 — Go workspace

**After repo layout (Sprint 47).**

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/render-go-workspace.sh
CGO_ENABLED=0 make build-modes
make go-modules
```

Removes `replace ../cofiswarm-mode-sdk` from mode `go.mod`; uses `~/cofiswarm/repos/go.work` workspace replace.
