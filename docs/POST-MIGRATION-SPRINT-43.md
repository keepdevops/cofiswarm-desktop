# Post-migration Sprint 43 — UI npm security

**After device ops sign-off (Sprint 42).**

```bash
cd ~/cofiswarm/repos/cofiswarm-ui
npm install && npm test

cd ~/cofiswarm/repos/cofiswarm-deploy
make security
```

Clears high/critical npm audit via `package.json` overrides; Dependabot weekly on cofiswarm-ui.
