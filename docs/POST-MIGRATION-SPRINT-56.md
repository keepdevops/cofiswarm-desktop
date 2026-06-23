# Post-migration Sprint 56 — remote push

**After release cut (Sprint 55).** Push all pinned repos + `v1.1.0` tags to GitHub.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/pin-repos.sh && git add repos.json && git commit -m "Pin repos."
./scripts/tag-all-repos.sh
./scripts/push-all-repos.sh
PUSH_TAG_FORCE=1 ./scripts/push-all-repos.sh   # if tag rejected on origin
REMOTE_REQUIRE=1 make remote-push
```

Gate is soft-pass until `REMOTE_REQUIRE=1` (after push).
