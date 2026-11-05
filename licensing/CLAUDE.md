# Licensing tooling

Split out of the root `CLAUDE.md`, which holds the rules that apply everywhere.

The runtime **no longer enforces a licence**. `resolveLicense()` is gone from
`bin/cofiswarm-desktop.mjs`, the stack starts unconditionally, and `cofiswarm-desktop activate` is a
no-op that says so. The *terms* in `legal/` are unchanged — this is still
proprietary software; only the technical gate went away.

The signing/verification tooling is still present and functional, so do not
delete it casually: `bin/license.mjs` is the **single verify implementation**,
imported by `licensing/license.mjs`, `licensing/issue.mjs`, and
`licensing-server/smoke.mjs`. It is repo-side tooling only: nothing in the shipped app imports
it, so it is excluded from the npm tarball (`!ccc_scripts/bin/license.mjs` in `files`) and
not copied into `dist/` by `stage-dist.sh`.
