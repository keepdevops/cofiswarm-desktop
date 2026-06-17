# Post-migration Sprint 46 — consolidated sign-off

**After sidecars (Sprint 45).**

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/pin-repos.sh
make post-migration
```

Optional live re-check (stack must be up):

```bash
POST_MIGRATION_LIVE=1 make post-migration-live
```

Renders `POST-MIGRATION-SIGNOFF.md` and refreshes all signoff keys in `repos.json`.
