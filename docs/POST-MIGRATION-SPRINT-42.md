# Post-migration Sprint 42 — launchd device ops

**After v1.1.0 release tags (Sprint 41).**

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make up
make device-ops    # gate + render DEVICE-OPS-SIGNOFF.md
```

Optional login agent:

```bash
make install-launchd
LAUNCHD_REQUIRE=1 make test-launchd-live-gate
```
