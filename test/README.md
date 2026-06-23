# Cofiswarm test layout

Mirrors production FHS under `standalone/`. See [docs/REPO-STANDARD-LAYOUT.md](../docs/REPO-STANDARD-LAYOUT.md) §15.

```bash
source test/scripts/env.sh
./test/scripts/assert-layout.sh dispatch
./test/scripts/init-standalone.sh
./test/scripts/reset-standalone.sh
```

Tests must use `COFISWARM_TEST_ROOT` — never write to host `/opt`, `/etc`, `/var`, `/run`.
