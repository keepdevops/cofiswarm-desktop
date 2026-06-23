# Post-migration Sprint 50 — Go CI workspace

**After per-repo CI (Sprint 49).** Mode plugins need `cofiswarm-mode-sdk` in GitHub Actions.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
INSTALL_REPO_CI_FORCE=1 ./scripts/install-repo-ci.sh
make go-ci
make post-migration           # capstone now includes Sprints 47–49
```

`templates/repo-ci.yml` checks out `cofiswarm-mode-sdk` and writes an ephemeral `go.work` when `go.mod` imports the SDK.
