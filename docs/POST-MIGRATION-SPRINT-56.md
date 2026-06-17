# Post-migration Sprint 56 — remote push

**After release cut (Sprint 55).** Push all pinned repos + `v1.1.0` tags to GitHub.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
PUSH_DRY_RUN=1 ./scripts/push-all-repos.sh
./scripts/push-all-repos.sh
REMOTE_REQUIRE=1 make remote-push
```

Gate is soft-pass until `REMOTE_REQUIRE=1` (after push).
