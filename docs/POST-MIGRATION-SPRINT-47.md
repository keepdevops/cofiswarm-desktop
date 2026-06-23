# Post-migration Sprint 47 — repo layout compliance

**Standalone repo track** (after post-migration capstone).

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make repo-layout
./scripts/install-repo-ci.sh cofiswarm-common   # pilot per-repo CI
```

Validates all 43 repos: `test/standalone` FHS, no `.gitmodules`, `assert-layout.sh` pass.
