# Post-migration Sprint 49 — per-repo CI

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/install-repo-ci.sh
make repo-ci
```

Installs `templates/repo-ci.yml` into each `cofiswarm-*` repo (skips existing, e.g. deploy).
