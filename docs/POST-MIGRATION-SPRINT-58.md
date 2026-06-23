# Post-migration Sprint 58 — remote complete

**After migration complete (Sprint 57).** Hard origin verification + push runbook closure.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/verify-remote-push.sh              # status (non-fatal)
./scripts/push-all-repos.sh                  # if drift
REMOTE_REQUIRE=1 make remote-complete
```

Renders `docs/REMOTE-COMPLETE-SIGNOFF.md`. Gate requires `REMOTE_REQUIRE=1` (no soft-pass).
