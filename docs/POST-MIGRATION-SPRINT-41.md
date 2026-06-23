# Post-migration Sprint 41 — v1.1.0 git tags

**After Sprint 40 release gate.**

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
make release    # gate + render + tag + tag-gate
```

`render-release-signoff` no longer re-runs the full gate (use `RELEASE_SKIP_GATE=1`).

Tags: `v1.1.0` on deploy + key repos; `v1.1.0-migration` on cofiswarmdev.
