# Post-migration Sprint 52 — published Go module CI

**After mode-sdk v0.1.0 on GitHub (Sprint 51).** Drop sibling checkout; use `GOPRIVATE` + `GITHUB_TOKEN`.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
INSTALL_REPO_CI_FORCE=1 ./scripts/install-repo-ci.sh
make go-ci
```

`templates/repo-ci.yml` sets `GOPRIVATE` / `GONOSUMDB` and git URL rewrite for private `keepdevops/*` modules. Local dev still uses `~/cofiswarm/repos/go.work`.
