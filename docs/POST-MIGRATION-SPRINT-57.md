# Post-migration Sprint 57 — migration complete (capstone)

**After remote push (Sprint 56).** Final sign-off tying release-cut, remote-push, and post-migration gates.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/pin-repos.sh
make migration-complete
REMOTE_REQUIRE=1 make migration-complete   # after origin push
```

Renders `docs/MIGRATION-COMPLETE-SIGNOFF.md`. Remote sync is soft-pass until `REMOTE_REQUIRE=1`.
