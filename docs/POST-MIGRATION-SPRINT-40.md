# Post-migration Sprint 40 — v1.1.0 release ops

**After observability sign-off.** Pins refresh, daily runbook, combined release gate.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/pin-repos.sh
make test-release-signoff-gate
make render-release-signoff    # → docs/DEVICE-RELEASE-SIGNOFF.md
```

Daily ops: `cofiswarm-deploy/docs/runbook.md`
