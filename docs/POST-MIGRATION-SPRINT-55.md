# Post-migration Sprint 55 — release cut (43-repo tags)

**After full device sign-off.** Annotated `v1.1.0` at each `repos.json` pin SHA.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/pin-repos.sh
./scripts/tag-all-repos.sh
make release-cut
```

Push: `git -C ~/cofiswarm/repos/<name> push origin v1.1.0` (all 43) · mono `v1.1.0-migration`.
