# Post-migration Sprint 51 — mode-sdk v0.1.0 release

**After Go CI workspace (Sprint 50).** Version the shared Go module and align mode plugins.

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
./scripts/tag-mode-sdk.sh
make mode-sdk-release
git -C ~/cofiswarm/repos/cofiswarm-mode-sdk push origin v0.1.0
MODE_SDK_REQUIRE_REMOTE=1 make test-mode-sdk-release-gate
```

Local builds still use `~/cofiswarm/repos/go.work` workspace replace; GitHub CI uses sibling checkout (Sprint 50).
