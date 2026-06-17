# Post-migration Sprint 44 — CI static gates

**After security sign-off (Sprint 43).**

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make ci
```

GitHub Actions `.github/workflows/ci.yml` runs `make test-ci-static-gate` on push/PR (Node 24, `setup-node@v6`).
