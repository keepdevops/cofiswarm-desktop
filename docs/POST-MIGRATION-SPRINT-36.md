# Post-migration Sprint 36 — migration sign-off

**Final gate** after SCALE-7 and UI ops (Sprints 32–35).

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/pin-repos.sh              # refresh repos.json pins → v1.1.0
make test-migration-signoff-gate
make render-migration-signoff       # writes docs/MIGRATION-SIGNOFF.md
```

`cofiswarm-gateway` archived in `repos.json` (UI nginx `:3000` is edge).
