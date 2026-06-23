# Post-migration Sprint 59 — operator handoff

**After remote complete (Sprint 58).** Consolidated verification + operator runbook closure.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/verify-migration.sh              # status (non-fatal)
make migration-handoff
REMOTE_REQUIRE=1 make migration-handoff    # after origin push
```

Renders `docs/MIGRATION-HANDOFF.md`. Gate requires remote-complete + strict `verify-migration.sh`.
